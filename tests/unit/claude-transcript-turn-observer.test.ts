/** Verify turn observer diagnostics and final delivery ordering (PRD §5.4). */
import { expect, test } from "vitest";
import { createTranscriptWatcher } from "../../src/claude/session/transcript.ts";
import type { ElwoodActivityEvent } from "../../src/core/activity/index.ts";
import type { ElwoodWarningEvent } from "../../src/core/types.ts";
import { TypedEmitter } from "../../src/events/emitter.ts";
import { assistant, nativeUser, tmpFile, writeRecords } from "./claude-transcript-helpers.ts";

test.each([
  "poll",
  "deferred",
  "hook",
  "final flush",
])("C-CLAUDE-15 a %s turn observation failure has its own warning", async (phase) => {
  const path = tmpFile();
  const order: string[] = [];
  const warnings: ElwoodWarningEvent[] = [];
  const hookErrors: unknown[] = [];
  const emitter = new TypedEmitter<{ activity: ElwoodActivityEvent }>();
  const promptError = new Error("private prompt listener error");
  emitter.on("activity", (event) => {
    order.push(event.kind);
    if (event.kind === "user_message") throw promptError;
  });
  const { watcher, finishSafely } = createTranscriptWatcher(
    "s",
    emitter,
    () => ({
      emitWarnings(batch) {
        warnings.push(...batch);
        order.push(...batch.map(({ code }) => code));
      },
    }),
    60_000,
    (_item, turnId, deliver) => {
      if (turnId === undefined) return;
      const fail = () => {
        throw new Error("private transcript observer error");
      };
      if (phase === "deferred") queueMicrotask(() => deliver(fail));
      else fail();
    },
  );
  try {
    writeRecords(path);
    watcher.observe(path);
    watcher.observeUserPromptHook({ path, turnId: "first", hasText: false });
    watcher.observeUserPromptHook({ path, turnId: "next", hasText: false });
    writeRecords(
      path,
      nativeUser("first", "first text"),
      assistant("reply"),
      nativeUser("next", "next text"),
    );

    if (phase === "final flush") finishSafely(() => order.push("exit"));
    else if (phase === "hook")
      emitter.observeErrors(
        (error) => hookErrors.push(error),
        () => watcher.scan(),
      );
    else await watcher.pollOnceForTests();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(order.slice(0, 3)).toEqual(["user_message", "assistant_message", "user_message"]);
    const codes = warnings.map(({ code }) => code).sort();
    expect(codes).toEqual(
      phase === "hook"
        ? ["claude_transcript_turn_observer_error"]
        : ["claude_prompt_listener_error", "claude_transcript_turn_observer_error"],
    );
    expect(warnings).toContainEqual(
      expect.objectContaining({
        code: "claude_transcript_turn_observer_error",
        agent: "claude",
        source: "terminal",
        severity: "warning",
      }),
    );
    expect(JSON.stringify(warnings)).not.toMatch(/private|first text|next text/);
    expect(hookErrors).toEqual(phase === "hook" ? [promptError, promptError] : []);
    if (phase === "final flush") expect(order.at(-1)).toBe("exit");
  } finally {
    finishSafely();
  }
});

test.each([
  "direct",
  "deferred",
  "after exit",
])("C-CLAUDE-15 contains the %s observer promise rejection", async (phase) => {
  const path = tmpFile();
  const warnings: ElwoodWarningEvent[] = [];
  const pending = Promise.withResolvers<void>();
  const { watcher, finishSafely } = createTranscriptWatcher(
    "s",
    new TypedEmitter<{ activity: ElwoodActivityEvent }>(),
    () => ({ emitWarnings: (batch) => warnings.push(...batch) }),
    60_000,
    (_item, _turnId, deliver) => {
      if (phase === "deferred") return queueMicrotask(() => deliver(() => pending.promise));
      return pending.promise;
    },
  );
  try {
    writeRecords(path);
    watcher.observe(path);
    writeRecords(path, nativeUser("turn", "text"));
    await watcher.pollOnceForTests();
    if (phase === "after exit") finishSafely();
    pending.reject(new Error("private observer failure"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(warnings.map(({ code }) => code)).toEqual(
      phase === "after exit" ? [] : ["claude_transcript_turn_observer_error"],
    );
  } finally {
    finishSafely();
  }
});

test("C-CLAUDE-15 turn evidence deferred past final delivery is discarded", () => {
  const path = tmpFile();
  const calls: string[] = [];
  let resume: (() => void) | undefined;
  const { watcher, finishSafely } = createTranscriptWatcher(
    "s",
    new TypedEmitter<{ activity: ElwoodActivityEvent }>(),
    undefined,
    60_000,
    (_item, _turnId, deliver) => {
      resume = () => deliver(() => calls.push("observer"));
    },
  );
  writeRecords(path);
  watcher.observe(path);
  writeRecords(path, nativeUser("turn", "text"));
  finishSafely(() => calls.push("exit"));
  expect(resume).toBeDefined();
  resume?.();
  expect(calls).toEqual(["exit"]);
});

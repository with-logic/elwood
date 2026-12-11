/** Verify turn observer diagnostics and final delivery ordering (PRD §5.4). */
import { expect, onTestFinished, test } from "vitest";
import { createTranscriptWatcher } from "../../src/claude/session/transcript.ts";
import type { ElwoodActivityEvent } from "../../src/core/activity/index.ts";
import type { ElwoodWarningEvent } from "../../src/core/types.ts";
import { TypedEmitter } from "../../src/events/emitter.ts";
import { assistant, nativeUser, tmpFile, writeRecords } from "./claude-transcript-helpers.ts";

type TurnObserver = NonNullable<Parameters<typeof createTranscriptWatcher>[4]>;
const observerWarning = "claude_transcript_turn_observer_error";
const promptWarning = "claude_prompt_listener_error";
const promptError = new Error("private prompt listener error");
const nextTick = () => new Promise<void>((resolve) => setImmediate(resolve));
const fail = () => {
  throw new Error("private transcript observer error");
};

function watchListenerFailures(onLiveRecord: TurnObserver) {
  const path = tmpFile();
  const order: string[] = [];
  const warnings: ElwoodWarningEvent[] = [];
  const emitter = new TypedEmitter<{ activity: ElwoodActivityEvent }>();
  const hookErrors: unknown[] = [];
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
    (item, turnId, deliver) => {
      if (turnId !== undefined) onLiveRecord(item, turnId, deliver);
    },
  );
  onTestFinished(() => finishSafely());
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

  return { watcher, finishSafely, emitter, hookErrors, order, warnings };
}

type WarningCase = {
  phase: string;
  observe: TurnObserver;
  run: (fixture: ReturnType<typeof watchListenerFailures>) => void | Promise<void>;
  expectedCodes: string[];
  expectedHookErrors: Error[];
  afterWarnings: string[];
};
const poll: WarningCase["run"] = ({ watcher }) => watcher.pollOnceForTests();

test.each([
  {
    phase: "poll",
    observe: fail,
    run: poll,
    expectedCodes: [promptWarning, observerWarning],
    expectedHookErrors: [],
    afterWarnings: [],
  },
  {
    phase: "deferred",
    observe: (_item, _turnId, deliver) => queueMicrotask(() => deliver(fail)),
    run: poll,
    expectedCodes: [promptWarning, observerWarning],
    expectedHookErrors: [],
    afterWarnings: [],
  },
  {
    phase: "hook",
    observe: fail,
    run: ({ watcher, emitter, hookErrors }) =>
      emitter.observeErrors(
        (error) => hookErrors.push(error),
        () => watcher.scan(),
      ),
    expectedCodes: [observerWarning],
    expectedHookErrors: [promptError, promptError],
    afterWarnings: [],
  },
  {
    phase: "final flush",
    observe: fail,
    run: ({ finishSafely, order }) => finishSafely(() => order.push("exit")),
    expectedCodes: [promptWarning, observerWarning],
    expectedHookErrors: [],
    afterWarnings: ["exit"],
  },
] satisfies WarningCase[])("C-CLAUDE-15 a $phase turn observation failure has its own warning", async ({
  observe,
  run,
  expectedCodes,
  expectedHookErrors,
  afterWarnings,
}) => {
  const fixture = watchListenerFailures(observe);
  await run(fixture);
  await nextTick();
  const { order, warnings, hookErrors } = fixture;
  expect(order.slice(0, 3)).toEqual(["user_message", "assistant_message", "user_message"]);
  expect(warnings.map(({ code }) => code).sort()).toEqual(expectedCodes);
  expect(warnings).toContainEqual(
    expect.objectContaining({
      code: observerWarning,
      elwoodSessionId: "s",
      agent: "claude",
      source: "terminal",
      severity: "warning",
    }),
  );
  expect(JSON.stringify(warnings)).not.toMatch(/private|first text|next text/);
  expect(hookErrors).toEqual(expectedHookErrors);
  expect(order.slice(3 + expectedCodes.length)).toEqual(afterWarnings);
});

async function pollWithObserver(onLiveRecord: TurnObserver) {
  const path = tmpFile();
  const warnings: ElwoodWarningEvent[] = [];
  const { watcher, finishSafely } = createTranscriptWatcher(
    "s",
    new TypedEmitter<{ activity: ElwoodActivityEvent }>(),
    () => ({ emitWarnings: (batch) => warnings.push(...batch) }),
    60_000,
    onLiveRecord,
  );
  onTestFinished(() => finishSafely());
  writeRecords(path);
  watcher.observe(path);
  writeRecords(path, nativeUser("turn", "text"));
  await watcher.pollOnceForTests();
  return { finishSafely, warnings };
}

test("C-CLAUDE-15 contains the direct observer promise rejection", async () => {
  const pending = Promise.withResolvers<void>();
  const { warnings } = await pollWithObserver(() => pending.promise);
  pending.reject(new Error("private observer failure"));
  await nextTick();
  expect(warnings.map(({ code }) => code)).toEqual([observerWarning]);
});

test("C-CLAUDE-15 contains the deferred observer promise rejection", async () => {
  const pending = Promise.withResolvers<void>();
  const { warnings } = await pollWithObserver((_item, _turnId, deliver) =>
    queueMicrotask(() => deliver(() => pending.promise)),
  );
  pending.reject(new Error("private observer failure"));
  await nextTick();
  expect(warnings.map(({ code }) => code)).toEqual([observerWarning]);
});

test("C-CLAUDE-15 contains the observer promise rejection after exit", async () => {
  const pending = Promise.withResolvers<void>();
  const { finishSafely, warnings } = await pollWithObserver(() => pending.promise);
  finishSafely();
  pending.reject(new Error("private observer failure"));
  await nextTick();
  expect(warnings).toEqual([]);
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

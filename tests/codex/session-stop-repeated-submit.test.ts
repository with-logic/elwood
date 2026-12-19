/** C-CODEX-31. A second authenticated submit can reuse the first prompt's native turn ID. */
import { expect, test, vi } from "vitest";
import type { CodexHookEventFor } from "../../src/codex/hooks/index.ts";
import { cancellableSubmission } from "../../src/core/input/submission-cancel.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { boundaries } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";
import { watchSettlement } from "./workspace-trust-answer-helpers.ts";

test.each([
  "replacement",
  "first already submitted",
  "first already submitted and verified",
  "first already submitted before SessionStart",
  "replacement after verified start",
  "same text",
  "later Stop",
  "original only",
  "foreign session",
  "subagent",
])("C-CODEX-31 prompt submissions during a pending Stop (%s)", async (scenario) => {
  const h = await launch();
  const { session } = h;
  const root = boundaries("plain-turn");
  const turn_id = root.start.payload.turn_id;
  const unattached = scenario.endsWith("before SessionStart");
  if (!unattached) await h.attach();
  const idle = () => h.paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70")));
  await idle();
  if (unattached) await vi.advanceTimersByTimeAsync(20000);
  const pty = ptys[0]!;
  const first = session.sendPrompt("first", { inputTarget: "unchecked" });
  await vi.advanceTimersByTimeAsync(250);
  await first;
  expect(pty.writes).toEqual([paste("first"), "\r"]);

  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<undefined>();
  const off = session.on("hook:Stop", () => {
    entered.resolve();
    return finish.promise;
  });
  const submit = async (prompt: string, session_id = "codex-1", child = false) => {
    const event = {
      hook_event_name: "UserPromptSubmit",
      cwd: h.cwd,
      session_id,
      turn_id,
      prompt,
    } satisfies CodexHookEventFor<"UserPromptSubmit">;
    const reply = await pty.dispatchHook(
      session.elwoodSessionId,
      child ? { ...event, agent_id: "child" } : event,
    );
    expect(reply.exitCode).toBe(0);
  };
  const original =
    scenario === "original only" || scenario === "foreign session" || scenario === "subagent";
  const earlyStart =
    scenario === "replacement after verified start" ||
    scenario === "first already submitted and verified";
  const start = async () => {
    h.append(root.start);
    await h.poll();
    expect(session.statusDecisions()).toContainEqual(
      expect.objectContaining({ evidence: "rollout_turn_started" }),
    );
  };
  const firstSubmitted = scenario.startsWith("first already");
  if (firstSubmitted) await submit("first");
  if (earlyStart && firstSubmitted) await start();
  const stop = h.stopHook(turn_id);
  let next: Promise<void>;
  let before: number;
  try {
    await Promise.race([
      entered.promise,
      stop.then(() => {
        throw new Error("Stop returned before handler entry");
      }),
    ]);
    if (!firstSubmitted) await submit("first");
    if (earlyStart && !firstSubmitted) await start();
    if (!original) {
      const replacement = scenario === "same text" ? "first" : "second";
      if (!firstSubmitted) await session.sendKeys(`${replacement}\r`);
      await submit(replacement);
    }
    if (scenario === "foreign session") await submit("second", "foreign");
    if (scenario === "subagent") await submit("second", "codex-1", true);
    before = pty.writes.length;
    next = session.sendMessage(
      "next",
      cancellableSubmission(undefined, new AbortController().signal),
    );
    const pending = watchSettlement(next);
    await vi.advanceTimersByTimeAsync(500);
    expect(pending.settled).toBe(false);
    expect(pty.writes).toHaveLength(before);
  } finally {
    off();
    finish.resolve(undefined);
    expect((await stop).exitCode).toBe(0);
  }
  if (!original) {
    expect(session.status).toBe("running");
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toHaveLength(before);
    if (scenario === "later Stop") {
      expect((await h.stopHook(turn_id)).exitCode).toBe(0);
    } else {
      if (unattached) await h.attach();
      if (!earlyStart) await start();
      await idle();
      expect(pty.writes).toHaveLength(before);
      h.append(root.end);
      await h.poll();
    }
  }
  await vi.advanceTimersByTimeAsync(500);
  expect(pty.writes.slice(before)).toEqual([paste("next"), "\r"]);
  await idle();
  await next;
});

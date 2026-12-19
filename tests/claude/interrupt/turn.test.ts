/** Claude can change turns without leaving running (PRD §5.3, C-API-38). */
import { afterEach, expect, test, vi } from "vitest";
import type { BashInput } from "../../../src/index.ts";
import { runningWithGuidance } from "../guidance-session-helpers.ts";
import { ptys } from "../helpers.ts";
import { disposeQuestionSessions } from "../question-session-helpers.ts";
import { runningTurn } from "../question-turn-helpers.ts";
import { promptFields } from "../session-user-activity-helpers.ts";
import { heldStopCases } from "./held-stop-cases.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

test.each([
  "staged",
  "entered",
])("C-API-38 a later %s caller prompt preempts the retry before its hook", async (stage) => {
  const h = await runningTurn("p1");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const interrupt = expect(h.session.interrupt({ timeoutMs: 500 })).rejects.toMatchObject({
    code: "interrupt_failed",
  });
  const offset = h.pty.writes.length;
  if (stage === "staged") await vi.advanceTimersByTimeAsync(200);
  const sent = h.session.sendPrompt("second", { inputTarget: "unchecked" });
  await vi.advanceTimersByTimeAsync(stage === "staged" ? 50 : 250);
  const atDeadline = h.pty.writes.slice(offset);
  await vi.advanceTimersByTimeAsync(250);
  await Promise.all([sent, interrupt]);
  const paste = "\x1b[200~second\x1b[201~";
  expect(atDeadline).toEqual(stage === "staged" ? [paste] : [paste, "\r"]);
});

test.each([
  "held Stop",
  "new prompt ID",
  "same prompt ID",
])("C-API-38 checks %s while Claude stays running", async (change) => {
  const { session, hook, submit, stop } = await runningWithGuidance();
  try {
    const pty = ptys[0];
    if (!pty) throw new Error("Session started without a fake PTY");
    if (change === "held Stop") await submit("note");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const done = vi.fn();
    const interrupted = session.interrupt().then(done);
    if (change === "held Stop") await stop("p1");
    else if (change === "same prompt ID") await submit("note");
    else await hook("UserPromptSubmit", promptFields("q1", "note"));
    await vi.advanceTimersByTimeAsync(250);
    expect(session.status).toBe("running");
    expect(done).not.toHaveBeenCalled();
    if (change === "same prompt ID") await stop("p1");
    await stop("q1");
    await interrupted;
    const escapes = pty.writes.filter((key) => key === "\x1b");
    expect(escapes).toHaveLength(change === "same prompt ID" ? 2 : 1);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test.each(
  heldStopCases,
)("C-API-38 a held Stop needs evidence that the queued turn started ($label)", async ({
  at: interruptAt,
  tool,
  followUp,
  escapes: expectedEscapes,
}) => {
  const screening = Promise.withResolvers<void>();
  const allow = Promise.withResolvers<undefined>();
  const { session, submit, stop, hook, guide } = await runningWithGuidance({
    screen: () => {
      screening.resolve();
      return allow.promise;
    },
  });
  try {
    const pty = ptys[0];
    if (!pty) throw new Error("Session started without a fake PTY");
    const screened = submit("note");
    await screening.promise;
    await stop("p1");
    expect(session.status).toBe("running");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const preToolUse = () =>
      hook("PreToolUse", {
        tool_name: "Bash",
        tool_input: { command: "true" } satisfies BashInput,
        tool_use_id: "tool",
        prompt_id: tool === "missing" ? undefined : tool === "old" ? "p1" : "q1",
        ...(tool === "child" ? { agent_id: "child" } : {}),
      });
    if (tool === "early") await preToolUse();
    let interrupted = interruptAt === "screening" ? session.interrupt() : undefined;
    if (interruptAt === "allow callback")
      session.on("activity", (event) => {
        if (event.kind === "hook_result" && event.hookEventName === "UserPromptSubmit")
          interrupted = session.interrupt();
      });
    allow.resolve(undefined);
    await screened;
    if (interruptAt === "tool callback")
      session.on("hook", (event) => {
        if (event.hook_event_name === "PreToolUse") interrupted = session.interrupt();
      });
    if (tool !== "none" && tool !== "early") await preToolUse();
    if (followUp) {
      const input = guide("more");
      await vi.advanceTimersByTimeAsync(250);
      await input;
    }
    if (interruptAt === "after") interrupted = session.interrupt();
    if (!interrupted) throw new Error(`Missing interrupt at ${interruptAt}`);
    if (followUp) await hook("UserPromptSubmit", promptFields(followUp, "more"));
    await vi.advanceTimersByTimeAsync(250);
    expect(session.status).toBe("running");
    const escapes = pty.writes.filter((key) => key === "\x1b");
    if (followUp) await hook("PostToolBatch", { prompt_id: "q1", tool_calls: [] });
    await stop("q1");
    await interrupted;
    expect(escapes).toHaveLength(expectedEscapes);
  } finally {
    allow.resolve(undefined);
    vi.useRealTimers();
    await session.teardown();
  }
});

test.each([
  "screening",
  "successor",
])("C-API-38 a superseded Stop cancels only for held guidance (%s)", async (kind) => {
  const stopping = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<undefined>();
  const screening = Promise.withResolvers<void>();
  const allow = Promise.withResolvers<undefined>();
  const { session, submit, guide, hook, stop } = await runningWithGuidance({
    stop: () => {
      stopping.resolve();
      return finish.promise;
    },
    screen: async (prompt) => {
      if (prompt === "more" && kind === "screening") {
        screening.resolve();
        await allow.promise;
      }
      return undefined;
    },
  });
  try {
    await submit("note");
    await hook("PostToolBatch", { prompt_id: "p1", tool_calls: [] });
    const first = stop("p1");
    await stopping.promise;
    await guide("more");
    const next = hook("UserPromptSubmit", promptFields(kind === "screening" ? "p1" : "q1", "more"));
    if (kind === "screening") await screening.promise;
    else await next;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const before = session.statusDecisions().length;
    const interrupted = session.interrupt();
    finish.resolve(undefined);
    await first;
    expect(session.statusDecisions()).toHaveLength(before);
    allow.resolve(undefined);
    await next;
    await vi.advanceTimersByTimeAsync(250);
    expect(session.status).toBe("running");
    await stop("q1");
    await interrupted;
    expect(ptys[0]?.writes.filter((key) => key === "\x1b")).toHaveLength(
      kind === "screening" ? 1 : 2,
    );
  } finally {
    finish.resolve(undefined);
    allow.resolve(undefined);
    vi.useRealTimers();
    await session.teardown();
  }
});

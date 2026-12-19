/** Claude can change turns without leaving running (PRD §5.3, C-API-38). */
import { afterEach, expect, test, vi } from "vitest";
import type { BashInput } from "../../../src/index.ts";
import { runningWithGuidance } from "../guidance-session-helpers.ts";
import { ptys } from "../helpers.ts";
import { disposeQuestionSessions } from "../question-session-helpers.ts";
import { runningTurn } from "../question-turn-helpers.ts";
import { promptFields } from "../session-user-activity-helpers.ts";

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

test.each([
  "screening",
  "screening before new tool",
  "allow callback",
  "allowed",
  "new tool",
  "callback tool",
  "guidance on queued tool",
  "successor to queued tool",
  "old tool",
  "child tool",
  "no ID",
])("C-API-38 a held Stop needs evidence that the queued turn started (%s)", async (when) => {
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
    let interrupted = when.startsWith("screening") ? session.interrupt() : undefined;
    if (when === "allow callback")
      session.on("activity", (event) => {
        if (event.kind === "hook_result" && event.hookEventName === "UserPromptSubmit")
          interrupted = session.interrupt();
      });
    allow.resolve(undefined);
    await screened;
    if (when === "allow callback") expect(interrupted).toBeDefined();
    if (when === "callback tool")
      session.on("hook", (event) => {
        if (event.hook_event_name === "PreToolUse") interrupted = session.interrupt();
      });
    if (when.endsWith("tool") || when === "no ID")
      await hook("PreToolUse", {
        tool_name: "Bash",
        tool_input: { command: "true" } satisfies BashInput,
        tool_use_id: "tool",
        prompt_id: when === "no ID" ? undefined : when === "old tool" ? "p1" : "q1",
        ...(when === "child tool" ? { agent_id: "child" } : {}),
      });
    if (when === "callback tool") expect(interrupted).toBeDefined();
    const another = when.endsWith("queued tool");
    if (another) {
      const input = guide("more");
      await vi.advanceTimersByTimeAsync(250);
      await input;
    }
    interrupted ??= session.interrupt();
    if (another)
      await hook(
        "UserPromptSubmit",
        promptFields(when === "guidance on queued tool" ? "q1" : "q2", "more"),
      );
    await vi.advanceTimersByTimeAsync(250);
    expect(session.status).toBe("running");
    const escapes = pty.writes.filter((key) => key === "\x1b");
    if (another) await hook("PostToolBatch", { prompt_id: "q1", tool_calls: [] });
    await stop("q1");
    await interrupted;
    const retry =
      when === "new tool" || when === "callback tool" || when === "guidance on queued tool";
    expect(escapes).toHaveLength(retry ? 2 : 1);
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

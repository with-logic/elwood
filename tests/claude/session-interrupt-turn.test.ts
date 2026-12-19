/** Claude can change turns without leaving running (PRD §5.3, C-API-38). */
import { afterEach, expect, test, vi } from "vitest";
import { runningWithGuidance } from "./guidance-session-helpers.ts";
import { ptys } from "./helpers.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";
import { questionTurnSession } from "./question-turn-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

test.each([
  "staged",
  "entered",
])("C-API-38 a later %s caller prompt preempts the retry before its hook", async (stage) => {
  const h = await questionTurnSession();
  await h.idle();
  await h.session.sendMessage("first");
  await h.hook("UserPromptSubmit", { prompt_id: "p1", prompt: "first" });
  await h.idle();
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
  "new guidance ID",
  "same guidance ID",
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
    else if (change === "same guidance ID") await submit("note");
    else await hook("UserPromptSubmit", { prompt_id: "q1", prompt: "note" });
    await vi.advanceTimersByTimeAsync(250);
    expect(session.status).toBe("running");
    expect(done).not.toHaveBeenCalled();
    if (change === "same guidance ID") await stop("p1");
    await stop("q1");
    await interrupted;
    const escapes = pty.writes.filter((key) => key === "\x1b");
    expect(escapes).toHaveLength(change === "same guidance ID" ? 2 : 1);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-API-38 a guidance turn can start after an interrupt without a second submit hook", async () => {
  const screening = Promise.withResolvers<void>();
  const allow = Promise.withResolvers<undefined>();
  const { session, submit, stop } = await runningWithGuidance({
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
    const interrupted = session.interrupt();
    allow.resolve(undefined);
    await screened;
    await vi.advanceTimersByTimeAsync(250);
    expect(session.status).toBe("running");
    await stop("q1");
    await interrupted;
    expect(pty.writes.filter((key) => key === "\x1b")).toHaveLength(1);
  } finally {
    allow.resolve(undefined);
    vi.useRealTimers();
    await session.teardown();
  }
});

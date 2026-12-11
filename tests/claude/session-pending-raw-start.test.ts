/** C-HOOK-11 raw submission screening cannot release a predecessor's queue early. */
import { afterEach, expect, test, vi } from "vitest";
import { claudeBoundarySignal } from "../../src/claude/hooks/stop-failure.ts";
import { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import { acceptanceSignalForSession } from "../../src/core/simple/acceptance-signal.ts";
import type { TurnBoundaryHook } from "../../src/core/simple/turn-types.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

const paste = (prompt: string) => `\x1b[200~${prompt}\x1b[201~`;
const initialWrites = [paste("first"), "\r"];
const rawPrompt = "raw successor";
const rawEnter = `${rawPrompt}\r`;
const reused = "first";

async function startFirst() {
  const h = await startPromptActivitySession();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const first = h.session.sendMessage("first");
  await vi.advanceTimersByTimeAsync(200);
  await first;
  await h.submit("first", reused);
  return h;
}

test.each([
  { label: "accepted", denied: false },
  { label: "denied", denied: true },
])("C-HOOK-11 a predecessor Stop waits for the unresolved $label raw successor", async ({
  denied,
}) => {
  const h = await startFirst();
  const enteredStop = Promise.withResolvers<void>();
  const finishStop = Promise.withResolvers<void>();
  const enteredSubmit = Promise.withResolvers<void>();
  const finishSubmit = Promise.withResolvers<void>();
  const ready = vi.fn();
  let end: Promise<unknown> | undefined;
  let start: Promise<unknown> | undefined;
  h.session.on("status", ({ status }) => {
    if (status === "ready") ready();
  });
  const offStop = h.session.on("hook:Stop", async () => {
    enteredStop.resolve();
    await finishStop.promise;
    return undefined;
  });
  h.session.on("hook:UserPromptSubmit", async (event) => {
    if (event.prompt !== rawPrompt) return undefined;
    enteredSubmit.resolve();
    await finishSubmit.promise;
    return denied ? { decision: "block", reason: "Test rejection" } : undefined;
  });

  try {
    end = h.hook({ hook_event_name: "Stop", prompt_id: reused });
    await enteredStop.promise;
    await h.session.sendKeys(rawEnter);
    start = h.submit(rawPrompt, "next");
    await enteredSubmit.promise;
    const held = h.session.sendMessage("held");
    void held.catch(() => undefined);

    finishStop.resolve();
    await end;
    await vi.advanceTimersByTimeAsync(2_100);
    expect(ready).not.toHaveBeenCalled();
    expect(h.session.status).toBe("running");
    expect(h.pty.writes).toEqual([...initialWrites, rawEnter]);

    finishSubmit.resolve();
    await start;
    if (!denied) {
      await vi.advanceTimersByTimeAsync(200);
      expect(ready).not.toHaveBeenCalled();
      expect(h.pty.writes).toEqual([...initialWrites, rawEnter]);
      offStop();
      await h.hook({ hook_event_name: "Stop", prompt_id: "next" });
    }
    await vi.advanceTimersByTimeAsync(200);
    expect(ready).toHaveBeenCalledOnce();
    expect(h.pty.writes).toEqual([...initialWrites, rawEnter, paste("held"), "\r"]);
    await held;
  } finally {
    finishStop.resolve();
    finishSubmit.resolve();
    await Promise.all([end, start]);
    vi.useRealTimers();
    await h.session.kill();
  }
});

test.each([
  "Stop",
  "StopFailure",
] as const)("C-HOOK-11 typing after raw Enter retains the reused-ID witness against late %s", async (hook_event_name) => {
  const h = await startFirst();
  const boundaries = vi.fn();
  h.session.on("hook", (event) => {
    if (event.hook_event_name === "Stop" || event.hook_event_name === "StopFailure")
      boundaries(
        claudeBoundarySignal(event as TurnBoundaryHook),
        acceptanceSignalForSession(h.session)(event as TurnBoundaryHook, rawPrompt),
      );
  });
  try {
    await h.session.sendKeys(Buffer.from(rawEnter));
    await h.session.sendKeys("x");
    await h.submit(rawPrompt, reused);
    const held = h.session.sendMessage("held");
    void held.catch(() => undefined);
    const before = h.session.statusDecisions().length;
    await h.hook({ hook_event_name, prompt_id: reused, error: "model_not_found" });
    await vi.advanceTimersByTimeAsync(200);
    expect(boundaries).toHaveBeenCalledExactlyOnceWith(undefined, false);
    expect(h.session.statusDecisions().slice(before)).toEqual([]);
    expect(h.session.status).toBe("running");
    expect(h.pty.writes.map(String)).toEqual([...initialWrites, rawEnter, "x"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("C-HOOK-11 unheard raw Enter expires with a warning and releases its deferred Stop", async () => {
  const h = await startFirst();
  const warnings = vi.fn();
  h.session.on("warning", warnings);
  try {
    await h.session.sendKeys(rawEnter);
    await h.hook({ hook_event_name: "Stop", prompt_id: reused });
    const held = h.session.sendMessage("held");
    void held.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.session.status).toBe("running");
    expect(h.pty.writes).toEqual([...initialWrites, rawEnter]);

    await vi.advanceTimersByTimeAsync(1_200);
    await held;
    expect(h.pty.writes).toEqual([...initialWrites, rawEnter, paste("held"), "\r"]);
    expect(warnings).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: "raw_start_unconfirmed" }),
    );
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("C-HOOK-11 shutdown discards pending raw input without resuming a deferred Stop", async () => {
  const h = await startFirst();
  const status = vi.fn();
  h.session.on("status", status);
  try {
    await h.session.sendKeys(rawEnter);
    await h.hook({ hook_event_name: "Stop", prompt_id: reused });
    expect(status).not.toHaveBeenCalled();
    vi.useRealTimers();
    await h.session.kill();
    expect(status.mock.calls.map(([event]) => event.status)).toEqual(["killed"]);
    expect(h.pty.writes).toEqual([...initialWrites, rawEnter]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("C-HOOK-11 a deferred Stop cannot revive readiness after another write completes", async () => {
  const h = await startFirst();
  try {
    const live = h.session;
    if (!(live instanceof ClaudeSessionImpl)) throw new Error("Expected a live Claude session");
    await live.sendKeys(rawEnter);
    await h.hook({ hook_event_name: "Stop", prompt_id: reused });
    // An already-forwarding guidance write can finish after the Stop was deferred.
    live.submissionLedger.noteCallerWrite();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(live.status).toBe("running");
    expect(h.pty.writes).toEqual([...initialWrites, rawEnter]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

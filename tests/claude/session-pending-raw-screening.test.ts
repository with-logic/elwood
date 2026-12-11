/** Claude predecessors can settle their own work while raw submit screening holds the queue. */
import { afterEach, expect, test, vi } from "vitest";
import { claudeBoundarySignal } from "../../src/claude/hooks/stop-failure.ts";
import { settleHookBoundary } from "../../src/core/simple/boundary-signal.ts";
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

type ScreenedSuccessor = {
  readonly h: Awaited<ReturnType<typeof startFirst>>;
  readonly ready: ReturnType<typeof vi.fn<() => void>>;
  readonly held: Promise<void>;
  readonly finishScreening: () => Promise<void>;
};

async function replayPredecessorStop(
  denied: boolean,
  verify: (replay: ScreenedSuccessor) => Promise<void>,
) {
  const h = await startFirst();
  const enteredStop = Promise.withResolvers<void>();
  const finishStop = Promise.withResolvers<void>();
  const enteredSubmit = Promise.withResolvers<void>();
  const finishSubmit = Promise.withResolvers<void>();
  const ready = vi.fn<() => void>();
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
    offStop();
    await vi.advanceTimersByTimeAsync(2_100);
    await verify({
      h,
      ready,
      held,
      async finishScreening() {
        finishSubmit.resolve();
        await start;
      },
    });
  } finally {
    finishStop.resolve();
    finishSubmit.resolve();
    await Promise.all([end, start]);
    vi.useRealTimers();
    await h.session.kill();
  }
}

test("C-HOOK-11 an accepted raw successor keeps the predecessor Stop's input held", () =>
  replayPredecessorStop(false, async ({ h, ready, held, finishScreening }) => {
    expect(ready).not.toHaveBeenCalled();
    expect(h.session.status).toBe("running");
    expect(h.pty.writes).toEqual([...initialWrites, rawEnter]);

    await finishScreening();
    await vi.advanceTimersByTimeAsync(200);
    expect(ready).not.toHaveBeenCalled();
    expect(h.pty.writes).toEqual([...initialWrites, rawEnter]);

    await h.hook({ hook_event_name: "Stop", prompt_id: "next" });
    await vi.advanceTimersByTimeAsync(200);
    expect(ready).toHaveBeenCalledOnce();
    expect(h.pty.writes).toEqual([...initialWrites, rawEnter, paste("held"), "\r"]);
    await held;
  }));

test("C-HOOK-11 a denied raw successor restores the predecessor Stop's release", () =>
  replayPredecessorStop(true, async ({ h, ready, held, finishScreening }) => {
    expect(ready).not.toHaveBeenCalled();
    expect(h.session.status).toBe("running");
    expect(h.pty.writes).toEqual([...initialWrites, rawEnter]);

    await finishScreening();
    await vi.advanceTimersByTimeAsync(200);
    expect(ready).toHaveBeenCalledOnce();
    expect(h.pty.writes).toEqual([...initialWrites, rawEnter, paste("held"), "\r"]);
    await held;
  }));

test("C-API-59 an accepted predecessor can fail while its raw successor is screened", async () => {
  const h = await startPromptActivitySession();
  const screening = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let submit: Promise<unknown> | undefined;
  h.session.on("hook:UserPromptSubmit", async ({ prompt }) => {
    if (prompt !== rawPrompt) return undefined;
    screening.resolve();
    await finish.promise;
    return undefined;
  });
  let acceptedBy: TurnBoundaryHook | undefined;
  const gate = { fail: vi.fn(), expectText: vi.fn() };
  h.session.on("hook", (event) => {
    if (event.hook_event_name === "UserPromptSubmit" && event.prompt === "first")
      acceptedBy = event;
    if (event.hook_event_name === "StopFailure")
      settleHookBoundary(gate, claudeBoundarySignal(event), acceptedBy);
  });
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const first = h.session.sendMessage("first");
    await vi.advanceTimersByTimeAsync(200);
    await first;
    await h.submit("first", reused);
    expect(acceptedBy).toBeDefined();
    await h.session.sendKeys(rawEnter);
    submit = h.submit(rawPrompt, "next");
    await screening.promise;
    const held = h.session.sendMessage("held");
    void held.catch(() => undefined);

    await h.hook({ hook_event_name: "StopFailure", error: "unknown_failure" });
    expect(gate.fail).not.toHaveBeenCalled();
    await h.hook({ hook_event_name: "StopFailure", prompt_id: reused, error: "model_not_found" });
    await vi.advanceTimersByTimeAsync(200);
    expect(gate.fail).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: "turn_failed", details: { agentError: "model_not_found" } }),
    );
    expect(h.session.status).toBe("running");
    expect(h.pty.writes).toEqual([...initialWrites, rawEnter]);
  } finally {
    finish.resolve();
    await submit;
    vi.useRealTimers();
    await h.session.kill();
  }
});

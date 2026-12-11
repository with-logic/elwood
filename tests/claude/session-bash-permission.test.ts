/** Native Bash pre-tool input hold and permission lifecycle on the fake PTY (C-ATTN-01/02). */
import { afterEach, expect, test, vi } from "vitest";
import { claudeNarrowPermission } from "../fixtures/claude-narrow-permission.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { resetFakes } from "./helpers.ts";
import { replay } from "./permission-replay.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test("C-ATTN-01 unrecognized screen before PermissionRequest holds paste, raw input stays usable and a fresh interrupt retires a late decision", async () => {
  let entered!: () => void;
  let finish!: (value: undefined) => void;
  const invoked = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const h = await replay(
    "off",
    () =>
      new Promise((resolve) => {
        finish = resolve;
        entered();
      }),
  );
  try {
    const before = [...h.pty.writes];
    const queued = h.session.sendMessage("wait for permission");
    void queued.catch(() => {});
    await h.draw(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(500);
    expect(h.pty.writes).toEqual(before);
    const pending = h.request();
    await invoked;
    await h.session.terminal.sendInput("\u001b");
    expect(h.pty.writes.at(-1)).toBe("\u001b");
    await h.draw("\u001b[2J\u001b[H⎿  Interrupted\r\nesc to interrupt\r\n❯ ");
    finish(undefined);
    expect((await pending).exitCode).toBe(0);
    expect(h.labels).toEqual([]);
    await h.draw(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.pty.writes.some((s) => s.includes("wait for permission"))).toBe(true);
    await queued;
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});
test.each([
  "off",
  "on",
] as const)("C-ATTN-02 live result for the matching tool releases Bash attention in Code Mode %s", async (mode) => {
  const h = await replay(mode);
  try {
    expect((await h.request()).exitCode).toBe(0);
    expect(h.session.status).toBe("blocked");
    h.record({ isSidechain: true });
    h.record({ sessionId: "foreign" });
    h.record({ promptId: "foreign" });
    expect(h.session.status).toBe("blocked");
    h.record();
    expect(h.session.status).toBe("running");
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});
test.each([
  "allow",
  "deny",
] as const)("C-ATTN-01 a caller %s decision remains authoritative", async (behavior) => {
  const h = await replay("off", async () => ({ behavior }));
  try {
    const before = [...h.pty.writes];
    const queued = h.session.sendGuidance("after the permission decision");
    void queued.catch(() => {});
    await h.draw(claudeNarrowPermission);
    await vi.advanceTimersByTimeAsync(500);
    expect(h.pty.writes).toEqual(before);

    const reply = await h.request();
    expect(JSON.parse(reply.stdout).hookSpecificOutput.decision.behavior).toBe(behavior);
    expect(h.labels).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(h.pty.writes).toEqual(before);

    await h.dispatch({ ...h.pre, hook_event_name: "PostToolUse", tool_response: "done" });
    await h.draw(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(1000);
    await queued;
    expect(h.pty.writes.some((data) => data.includes("after the permission decision"))).toBe(true);
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});

test("C-ATTN-01 an idle repaint between two tool requests preserves the newer pre-tool hold", async () => {
  const h = await replay("off");
  try {
    await h.request();
    const second = { ...h.pre, tool_use_id: "second" };
    await h.dispatch(second);
    const queued = h.session.sendMessage("after both");
    void queued.catch(() => {});
    const before = [...h.pty.writes];
    await h.draw("\u001b[2J\u001b[Hesc to interrupt\r\n❯ ");
    await h.draw(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(500);
    expect(h.pty.writes).toEqual(before);
    await h.dispatch({ ...second, hook_event_name: "PermissionRequest" });
    expect(h.session.status).toBe("blocked");
    for (const call of [second, h.pre]) {
      await h.dispatch({ ...call, hook_event_name: "PostToolUse", tool_response: "done" });
    }
    await h.draw(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(1000);
    await queued;
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});

test("C-ATTN-02 a delayed Stop cannot make a newer pending approval ready", async () => {
  const enteredStop = Promise.withResolvers<void>();
  const finishStop = Promise.withResolvers<undefined>();
  const enteredPermission = Promise.withResolvers<void>();
  const finishPermission = Promise.withResolvers<{ behavior: "allow" }>();
  const h = await replay("off", () => {
    enteredPermission.resolve();
    return finishPermission.promise;
  });
  try {
    const detach = h.session.on("hook:Stop", () => {
      enteredStop.resolve();
      return finishStop.promise;
    });
    const stop = {
      hook_event_name: "Stop",
      session_id: h.pre["session_id"],
      prompt_id: h.pre["prompt_id"],
      stop_hook_active: false,
      last_assistant_message: "done",
    };
    const prior = h.dispatch(stop);
    await enteredStop.promise;
    const queued = h.session.sendMessage("new prompt");
    void queued.catch(() => {});
    const approval = h.request();
    await enteredPermission.promise;
    finishStop.resolve(undefined);
    await prior;
    expect(h.session.status).toBe("running");
    const before = [...h.pty.writes];
    finishPermission.resolve({ behavior: "allow" });
    await approval;
    await h.dispatch({ ...h.pre, hook_event_name: "PostToolUse", tool_response: "done" });
    await vi.advanceTimersByTimeAsync(500);
    expect(h.session.status).toBe("running");
    expect(h.pty.writes).toEqual(before);
    detach();
    await h.dispatch(stop);
    await h.draw(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(1000);
    await queued;
    expect(h.pty.writes.some((data) => data.includes("new prompt"))).toBe(true);
  } finally {
    finishStop.resolve(undefined);
    finishPermission.resolve({ behavior: "allow" });
    vi.useRealTimers();
    await h.session.teardown();
  }
});

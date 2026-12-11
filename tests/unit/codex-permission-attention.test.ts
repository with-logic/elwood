/** An in-turn Bash approval retains user control of the PTY until the native invocation ends (C-ATTN-01/02). */
import { afterEach, expect, test, vi } from "vitest";
import * as codex from "../codex/helpers.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import {
  abortedPayload,
  approvalCompletion,
  approvalRequest,
} from "../helpers/codex-approval-survey.ts";
import {
  preparePermissionReplay,
  resetPermissionReplay,
} from "../helpers/codex-permission-replay.ts";

afterEach(resetPermissionReplay);
async function replay({
  decision,
  rolloutMatchesNativeSession = true,
}: {
  decision?: "allow" | "deny";
  rolloutMatchesNativeSession?: boolean;
} = {}) {
  const replay = await preparePermissionReplay({
    handler: () => decision && { behavior: decision },
    rolloutMatchesNativeSession,
  });
  try {
    await replay.dispatch(approvalRequest);
    return replay;
  } catch (error) {
    vi.useRealTimers();
    await replay.session.teardown();
    throw error;
  }
}
test("C-ATTN-01 Codex raises a Bash approval before its menu and coalesces the repaint", async () => {
  const { session, pty, attention } = await replay();
  try {
    expect(session.status).toBe("blocked");
    expect(attention).toEqual(["hook:codex-approval-dialog"]);
    pty.emitData(codexCommandApprovalRender);
    await vi.advanceTimersByTimeAsync(500);
    await session.terminal.settled();
    expect(attention).toEqual(["hook:codex-approval-dialog"]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
test("C-ATTN-02 the declined CommandExecution releases its hidden approval", async () => {
  const { session, append } = await replay();
  try {
    expect(session.status).toBe("blocked");
    append({ ...approvalCompletion, thread_id: "foreign" });
    expect(session.status).toBe("blocked");
    append(approvalCompletion);
    expect(session.status).toBe("running");
    append(abortedPayload);
    expect(session.status).toBe("ready");
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
test.each([
  "allow",
  "deny",
] as const)("C-ATTN-01 caller decision %s owns the hook", async (decision) => {
  const { session, attention } = await replay({ decision });
  try {
    expect(attention).toEqual([]);
    expect(session.status).toBe("running");
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-ATTN-02 disappearing approval text cannot release a hook, but a fresh turn ending can", async () => {
  const { session, pty } = await replay();
  try {
    pty.emitData(codexCommandApprovalRender);
    await vi.advanceTimersByTimeAsync(10);
    await session.terminal.settled();
    pty.emitData("\u001b[2J\u001b[H");
    codex.showComposer(pty);
    await vi.advanceTimersByTimeAsync(10);
    await session.terminal.settled();
    expect(session.status).toBe("blocked");
    pty.emitData("\u001b[2J\u001b[H• Working (4s • esc to interrupt)\r\n› ");
    await vi.advanceTimersByTimeAsync(10);
    await session.terminal.settled();
    expect(session.status).toBe("blocked");
    pty.emitData("\u001b[2J\u001b[H");
    codex.showComposer(pty);
    await vi.advanceTimersByTimeAsync(10);
    await session.terminal.settled();
    expect(session.status).toBe("ready");
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-ATTN-02 a caller-blocked Stop preserves the approval until Codex accepts a Stop", async () => {
  const { session, dispatch } = await replay();
  const stop = { ...approvalRequest, hook_event_name: "Stop", stop_hook_active: false };
  try {
    const off = session.on("hook:Stop", () => ({ decision: "block", reason: "continue" }));
    await dispatch(stop);
    expect(session.status).toBe("blocked");
    off();
    await dispatch(stop);
    expect(session.status).toBe("ready");
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-ATTN-02 a foreign rollout cannot clear a live approval even with a copied receipt", async () => {
  const { session, append } = await replay({ rolloutMatchesNativeSession: false });
  try {
    append(approvalCompletion);
    expect(session.status).toBe("blocked");
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-ATTN-01 a pending caller decision allows raw keys and holds sendPrompt until settled", async () => {
  const deciding = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<{ behavior: "allow" }>();
  const { session, pty, dispatch } = await preparePermissionReplay({
    handler: () => {
      deciding.resolve();
      return answer.promise;
    },
  });
  const request = dispatch(approvalRequest);
  try {
    await deciding.promise;
    expect(session.status).toBe("running");
    const before = [...pty.writes];
    const pending = session.sendPrompt("after approval");
    void pending.catch(() => {});
    await session.sendKeys("\u001b[B");
    expect(pty.writes.slice(before.length)).toEqual(["\u001b[B"]);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes.slice(before.length)).toEqual(["\u001b[B"]);
    answer.resolve({ behavior: "allow" });
    expect((await request).exitCode).toBe(0);
    await vi.advanceTimersByTimeAsync(500);
    await pending;
    expect(pty.writes.slice(before.length)).toEqual([
      "\u001b[B",
      "\u001b[200~after approval\u001b[201~",
      "\r",
    ]);
  } finally {
    answer.resolve({ behavior: "allow" });
    await request;
    vi.useRealTimers();
    await session.teardown();
  }
});

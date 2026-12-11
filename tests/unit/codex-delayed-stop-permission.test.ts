/** A delayed Stop cannot release a queued message into a newer Codex permission request (C-ATTN-02). */
import { afterEach, expect, test, vi } from "vitest";
import { onNativeBoundary } from "../../src/core/simple/native-boundary.ts";
import { abortedPayload, approvalRequest } from "../helpers/codex-approval-survey.ts";
import {
  preparePermissionReplay,
  resetPermissionReplay,
} from "../helpers/codex-permission-replay.ts";

afterEach(resetPermissionReplay);

test("C-ATTN-02 a delayed Stop and subsequent caller allow leave the queued message for the next owning Stop", async () => {
  const stopEntered = Promise.withResolvers<void>();
  const stopReply = Promise.withResolvers<undefined>();
  const decisionEntered = Promise.withResolvers<void>();
  const decisionReply = Promise.withResolvers<{ behavior: "allow" }>();
  const { session, pty, dispatch, append } = await preparePermissionReplay({
    handler: () => {
      decisionEntered.resolve();
      return decisionReply.promise;
    },
  });
  const stop = {
    session_id: approvalRequest["session_id"],
    turn_id: approvalRequest["turn_id"],
    hook_event_name: "Stop",
    stop_hook_active: false,
    last_assistant_message: "done",
  };
  const off = session.on("hook:Stop", () => {
    stopEntered.resolve();
    return stopReply.promise;
  });
  const boundaries = vi.fn();
  const unobserve = onNativeBoundary(session, boundaries);
  const statuses: string[] = [];
  session.on("status", ({ status }) => statuses.push(status));

  try {
    const stale = dispatch(stop);
    await stopEntered.promise;
    const approval = dispatch(approvalRequest);
    await decisionEntered.promise;
    expect(session.status).toBe("running");
    const before = [...pty.writes];
    const queued = Promise.allSettled([session.sendMessage("after the owning Stop")]);
    stopReply.resolve(undefined);
    await stale;
    expect.soft(boundaries).not.toHaveBeenCalled();
    expect.soft(statuses).not.toContain("ready");

    decisionReply.resolve({ behavior: "allow" });
    await approval;
    await vi.advanceTimersByTimeAsync(500);
    expect.soft(statuses).not.toContain("ready");
    expect.soft(pty.writes).toEqual(before);

    off();
    await dispatch(stop);
    await vi.advanceTimersByTimeAsync(500);
    expect(statuses).toContain("ready");
    expect(boundaries).toHaveBeenCalledExactlyOnceWith({
      kind: "stop",
      turnId: stop.turn_id,
      signal: "done",
    });
    expect(await queued).toEqual([{ status: "fulfilled", value: undefined }]);
    expect(pty.writes.slice(before.length)).toEqual([
      "\u001b[200~after the owning Stop\u001b[201~",
      "\r",
    ]);
  } finally {
    unobserve();
    append(abortedPayload);
    stopReply.resolve(undefined);
    decisionReply.resolve({ behavior: "allow" });
    vi.useRealTimers();
    await session.teardown();
  }
});

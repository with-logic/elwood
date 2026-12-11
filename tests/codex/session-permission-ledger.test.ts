/** Codex permission callbacks cannot publish for ended or superseded submissions (PRD §7A.3). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { approvalRequest } from "../helpers/codex-approval-survey.ts";
import { resetFakes, rolloutHeader, showComposer, tempDir } from "./helpers.ts";
import { permissionHookReplay } from "./permission-hook-replay.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test("C-ATTN-02 a permission callback received on an interrupted turn cannot bring back its hold", async () => {
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<undefined>();
  const h = await permissionHookReplay(() => {
    entered.resolve();
    return decision.promise;
  });
  let pending: Promise<unknown> | undefined;
  try {
    await h.session.sendKeys("\u001b");
    h.pty.emitData("\u001b[2J\u001b[HConversation interrupted\r\n› ");
    await vi.advanceTimersByTimeAsync(10);
    await h.session.terminal.settled();
    expect(h.session.status).toBe("ready");

    pending = h.dispatch(h.request);
    await entered.promise;
    decision.resolve(undefined);
    await pending;
    expect(h.session.status).toBe("ready");
    if (!(h.session instanceof CodexSessionImpl)) throw new Error("Expected a Codex session");
    expect(h.session.permissionAttention?.holdsInput).toBe(false);
  } finally {
    decision.resolve(undefined);
    await pending;
    vi.useRealTimers();
    await h.session.teardown();
  }
});

function verifiedRollout() {
  const path = join(tempDir(), "rollout.jsonl");
  writeFileSync(path, rolloutHeader(String(approvalRequest["session_id"])));
  const appendStart = (turn_id: unknown) =>
    appendFileSync(
      path,
      `${JSON.stringify({
        type: "event_msg",
        timestamp: new Date().toISOString(),
        payload: { type: "task_started", turn_id },
      })}\n`,
    );
  return { path, appendStart };
}

test("C-ATTN-02 a permission result from the previous submission cannot block a verified successor", async () => {
  const { path, appendStart } = verifiedRollout();
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<undefined>();
  const h = await permissionHookReplay(
    () => {
      entered.resolve();
      return decision.promise;
    },
    { transcript_path: path },
  );
  let pending: Promise<unknown> | undefined;
  try {
    if (!(h.session instanceof CodexSessionImpl)) throw new Error("Expected a Codex session");
    const first = h.session.submissionLedger.current;
    expect(first).toBeDefined();
    appendStart(h.request["turn_id"]);
    await vi.advanceTimersByTimeAsync(250);
    expect(h.session.submissionLedger.current).toBe(first);
    const request = { ...h.request, tool_use_id: "reused-call" };
    pending = h.dispatch(request);
    await entered.promise;
    appendStart("verified-successor");
    await vi.advanceTimersByTimeAsync(250);
    expect(h.session.submissionLedger.current).not.toBe(first);

    decision.resolve(undefined);
    await pending;
    expect(h.session.status).toBe("running");
    expect(h.session.permissionAttention?.holdsInput).toBe(false);

    const successor = { ...request, turn_id: "verified-successor" };
    await h.dispatch(successor);
    expect(h.session.status).toBe("blocked");
    await h.dispatch({ ...request, hook_event_name: "PostToolUse" });
    expect(h.session.status).toBe("blocked");
    await h.dispatch({ ...successor, hook_event_name: "PostToolUse" });
    expect(h.session.status).toBe("running");
  } finally {
    decision.resolve(undefined);
    await pending;
    vi.useRealTimers();
    await h.session.teardown();
  }
});

test("C-ATTN-02 a visible approval continues to hold input after ledger succession", async () => {
  const { path, appendStart } = verifiedRollout();
  const h = await permissionHookReplay(undefined, { transcript_path: path });
  try {
    if (!(h.session instanceof CodexSessionImpl)) throw new Error("Expected a Codex session");
    const before = h.session.submissionLedger.current;
    appendStart(h.request["turn_id"]);
    await vi.advanceTimersByTimeAsync(250);
    await h.dispatch(h.request);
    h.pty.emitData(codexCommandApprovalRender);
    await vi.advanceTimersByTimeAsync(10);
    await h.session.terminal.settled();
    expect(h.session.status).toBe("blocked");
    expect(h.session.permissionAttention?.holdsInput).toBe(true);

    const writes = h.pty.writes.length;
    const queued = h.session.sendPrompt("after composer clearance");
    void queued.catch(() => {});
    appendStart("verified-successor");
    await vi.advanceTimersByTimeAsync(500);
    expect(h.session.submissionLedger.current).not.toBe(before);
    expect(h.session.permissionAttention?.holdsInput).toBe(false);
    expect(h.session.status).toBe("blocked");
    expect(h.pty.writes.slice(writes)).toEqual([]);

    h.pty.emitData("\u001b[2J\u001b[H");
    showComposer(h.pty);
    await vi.advanceTimersByTimeAsync(750);
    await h.session.terminal.settled();
    expect(h.session.status).toBe("running");
    expect(h.pty.writes.slice(writes)).toEqual([
      "\u001b[200~after composer clearance\u001b[201~",
      "\r",
    ]);
    await queued;
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});

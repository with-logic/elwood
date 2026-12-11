/** Forward records can retire only their live Codex permission (C-ATTN-02). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodSessionStatus } from "../../src/core/types.ts";
import {
  approvalAbort,
  approvalCompletion,
  approvalRequest,
} from "../helpers/codex-approval-survey.ts";
import { resetFakes, rolloutHeader, tempDir } from "./helpers.ts";
import { permissionHookReplay } from "./permission-hook-replay.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

const nativeSessionId = String(approvalRequest["session_id"]);
function rollout(sessionId = nativeSessionId) {
  const path = join(tempDir(), "rollout.jsonl");
  writeFileSync(path, rolloutHeader(sessionId));
  const append = (payload: unknown, time = Date.now()) => {
    const row = { type: "event_msg", timestamp: new Date(time).toISOString(), payload };
    appendFileSync(path, `${JSON.stringify(row)}\n`);
  };
  return { path, append };
}

async function scan() {
  await vi.advanceTimersByTimeAsync(250);
}

test("C-ATTN-02 only a current matching command record clears its own request", async () => {
  const r = rollout();
  const h = await permissionHookReplay(undefined, { transcript_path: r.path });
  try {
    await h.dispatch(h.request);
    expect(h.session.status).toBe("blocked");
    r.append(approvalCompletion, Date.now() - 1);
    r.append({ ...approvalCompletion, thread_id: "foreign" });
    r.append({ ...approvalCompletion, turn_id: "previous" });
    await scan();
    expect(h.session.status).toBe("blocked");
    r.append(approvalCompletion);
    await scan();
    expect(h.session.status).toBe("running");
    const before = h.pty.writes.length;
    const queued = h.session.sendPrompt("after verified tool completion");
    void queued.catch(() => {});
    await vi.advanceTimersByTimeAsync(500);
    await queued;
    expect(h.pty.writes.slice(before)).toEqual([
      "\u001b[200~after verified tool completion\u001b[201~",
      "\r",
    ]);
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});

test("C-ATTN-02 a matching completion and aborted turn can clear in one scan", async () => {
  const r = rollout();
  const h = await permissionHookReplay(undefined, { transcript_path: r.path });
  try {
    await h.dispatch(h.request);
    expect(h.session.status).toBe("blocked");
    const statuses: ElwoodSessionStatus[] = [];
    h.session.on("status", ({ status }) => statuses.push(status));
    r.append(approvalCompletion);
    r.append(approvalAbort);
    await scan();
    expect(statuses).toEqual(["running", "ready"]);
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});

test("C-CODEX-30 permission completion does not publish ready before a successor in the same scan", async () => {
  const r = rollout();
  const h = await permissionHookReplay(undefined, { transcript_path: r.path });
  try {
    r.append({ type: "task_started", turn_id: h.request["turn_id"] });
    await scan();
    await h.dispatch(h.request);
    expect(h.session.status).toBe("blocked");
    const statuses: ElwoodSessionStatus[] = [];
    h.session.on("status", ({ status }) => statuses.push(status));
    const before = [...h.pty.writes];
    void h.session.sendMessage("after successor").catch(() => {});
    r.append(approvalAbort);
    r.append({ type: "task_started", turn_id: "successor" });
    await scan();
    expect([...statuses]).toEqual(["running"]);
    expect(h.pty.writes).toEqual(before);
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});

test("C-ATTN-02 a previously pathless approval can clear when its verified path returns", async () => {
  const mismatched = rollout("foreign");
  const verified = rollout();
  const h = await permissionHookReplay();
  try {
    await h.dispatch(h.request);
    expect(h.session.status).toBe("blocked");
    const evidenceHook = { ...h.request, hook_event_name: "PreToolUse" };
    await h.dispatch(evidenceHook, { transcript_path: mismatched.path });
    mismatched.append(approvalAbort);
    await scan();
    expect(h.session.status).toBe("blocked");
    await h.dispatch(evidenceHook, { transcript_path: verified.path });
    // A malformed locator on the next hook must leave the previous verified reader usable.
    await h.dispatch(evidenceHook, { transcript_path: 42 });
    verified.append(approvalAbort);
    await scan();
    expect(h.session.status).toBe("ready");
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});

test("C-ATTN-02 a committed failure is delivered before approval clearance", async () => {
  const r = rollout();
  const h = await permissionHookReplay(undefined, { transcript_path: r.path });
  try {
    await h.dispatch(h.request);
    expect(h.session.status).toBe("blocked");
    const events: string[] = [];
    h.session.on("codex:transcript", () => {
      events.push("raw");
      throw new Error("raw observer failed");
    });
    h.session.on("activity", ({ kind, source }) => {
      if (source === "transcript") events.push(kind);
    });
    h.session.on("status", ({ status }) => events.push(status));
    r.append({
      type: "task_complete",
      turn_id: h.request["turn_id"],
      error: { message: "provider rejected the turn" },
    });
    await scan();
    expect([...events]).toEqual(["raw", "other", "turn_failure", "ready"]);
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});

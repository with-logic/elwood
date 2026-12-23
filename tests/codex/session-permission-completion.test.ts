/** Codex tool completion and raw tool-name ownership (C-ATTN-01/02). */
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodSessionStatus } from "../../src/index.ts";
import { beforeApproval } from "../helpers/codex-approval-survey.ts";
import { resetFakes } from "./helpers.ts";
import { permissionHookReplay } from "./permission-hook-replay.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test.each([
  {},
  { sandbox_permissions: "require_escalated" },
])("C-ATTN-02 only the matching PostToolUse clears the inferred Bash invocation (added %j)", async (added) => {
  const pre = beforeApproval.findLast((hook) => hook.name === "PreToolUse")!.detail;
  const h = await permissionHookReplay(undefined, { transcript_path: "/missing/record.jsonl" });
  try {
    const tool_input = Object.assign({}, h.request["tool_input"], added);
    await h.dispatch({ ...h.request, tool_input });
    expect(h.session.status).toBe("blocked");
    const completion = { ...pre, hook_event_name: "PostToolUse", tool_response: "" };
    await h.dispatch({ ...completion, tool_use_id: "unrelated" });
    expect(h.session.status).toBe("blocked");
    await h.dispatch(completion);
    expect(h.session.status).toBe("running");
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});

test("C-ATTN-01 a raw tool name with the public unknown prefix is not a native question", async () => {
  const h = await permissionHookReplay();
  try {
    await h.dispatch({ ...h.request, tool_name: "request_user_input_async" });
    expect(h.session.status).toBe("running");
    await h.dispatch({ ...h.request, tool_name: "unknown:request_user_input_async" });
    expect(h.session.status).toBe("blocked");
    await h.dispatch(h.stop);
    expect(h.session.status).toBe("ready");
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});

test.each([
  { name: "empty", toolName: "", afterCompletion: "blocked" },
  { name: "custom", toolName: "custom.run", afterCompletion: "running" },
] satisfies Array<{
  name: string;
  toolName: string;
  afterCompletion: ElwoodSessionStatus;
}>)("C-ATTN-02 matching PostToolUse by native tool name ($name)", async ({
  toolName,
  afterCompletion,
}) => {
  const h = await permissionHookReplay();
  try {
    const request = { ...h.request, tool_name: toolName, tool_use_id: "invocation" };
    expect((await h.dispatch(request)).exitCode).toBe(0);
    expect(h.session.status).toBe("blocked");
    const before = h.pty.writes.length;
    const queued = h.session.sendPrompt("next");
    void queued.catch(() => {});
    const completion = { ...request, hook_event_name: "PostToolUse", tool_response: "" };
    expect((await h.dispatch(completion)).exitCode).toBe(0);
    expect(h.session.status).toBe(afterCompletion);
    if (afterCompletion === "blocked") {
      await vi.advanceTimersByTimeAsync(500);
      expect(h.pty.writes.slice(before)).toEqual([]);
      expect((await h.dispatch(h.stop)).exitCode).toBe(0);
    }
    await vi.advanceTimersByTimeAsync(250);
    h.paintDraft("next");
    await vi.advanceTimersByTimeAsync(250);
    await queued;
    expect(h.pty.writes.slice(before)).toEqual(["\x1b[200~next\x1b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});

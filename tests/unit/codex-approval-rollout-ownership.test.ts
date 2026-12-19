/** Codex rollout permission receipts must belong to the current root turn (C-ATTN-02). */
import { expect, test, vi } from "vitest";
import { CodexApprovals } from "../../src/codex/session/approval/index.ts";
import type { PermissionAttention } from "../../src/runtime/session/permission-attention.ts";

const path = "/owned/rollout.jsonl";
const base = { cwd: "/project", session_id: "native", turn_id: "turn", transcript_path: path };
const submit = { ...base, hook_event_name: "UserPromptSubmit", prompt: "inspect" } as const;
const stop = { ...base, hook_event_name: "Stop", stop_hook_active: false } as const;
const permission = {
  ...base,
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: { command: "pwd" },
  tool_use_id: "tool",
} as const;
const ending = { type: "turn_aborted", turn_id: "turn" };
const timestamp = "2026-12-11T12:00:03.000Z";
const row = (payload: unknown) => ({ type: "event_msg", timestamp, payload });

type EarlyRequests = NonNullable<ConstructorParameters<typeof CodexApprovals>[3]>;

function harness(tracksTurnEnd = true, early?: EarlyRequests) {
  const attention = {
    begin: vi.fn<PermissionAttention["begin"]>(() =>
      vi.fn<ReturnType<PermissionAttention["begin"]>>(),
    ),
    complete: vi.fn<PermissionAttention["complete"]>(),
    discard: vi.fn<PermissionAttention["discard"]>(),
    end: vi.fn<PermissionAttention["end"]>(),
    holdsInput: true,
    tracksTurnEnd,
    acceptsEndingAt: vi.fn<PermissionAttention["acceptsEndingAt"]>(() => true),
  } satisfies ConstructorParameters<typeof CodexApprovals>[0];
  let nativeSessionId = "native";
  let current = { turnId: "turn", owner: { generation: 1 } };
  const approvals = new CodexApprovals(
    attention,
    () => nativeSessionId,
    (turnId) => (turnId === current.turnId ? current.owner : undefined),
    early,
  );
  return {
    approvals,
    attention,
    advance: (turnId: string) => {
      current = { turnId, owner: { generation: current.owner.generation + 1 } };
    },
    changeNativeOwner: () => {
      nativeSessionId = "foreign";
    },
  };
}

test("C-ATTN-02 only a timestamped root turn ending from its own path may finalize", () => {
  const { approvals, attention, changeNativeOwner } = harness();
  expect(approvals.record(path, row(ending))).toBeUndefined();
  approvals.hook(submit);
  expect(approvals.record("/foreign", row(ending))).toBeUndefined();
  expect(approvals.record(path, null)).toBeUndefined();
  expect(approvals.record(path, { ...row(ending), type: "response_item" })).toBeUndefined();
  expect(approvals.record(path, { ...row(ending), timestamp: 1 })).toBeUndefined();
  expect(approvals.record(path, { ...row(ending), timestamp: "invalid" })).toBeUndefined();
  expect(approvals.record(path, row(null))).toBeUndefined();
  expect(approvals.record(path, row({ ...ending, root_turn_id: "other" }))).toBeUndefined();
  expect(approvals.record(path, row({ ...ending, thread_id: "foreign" }))).toBeUndefined();
  attention.tracksTurnEnd = false;
  expect(approvals.record(path, row(ending))).toBeUndefined();
  attention.tracksTurnEnd = true;
  attention.acceptsEndingAt.mockReturnValueOnce(false);
  expect(approvals.record(path, row(ending))).toBeUndefined();
  changeNativeOwner();
  expect(approvals.record(path, row(ending))).toBeUndefined();
  expect(attention.end).not.toHaveBeenCalled();
});

test("C-ATTN-02 a newer permission or prompt invalidates an ending during public delivery", () => {
  const { approvals, attention, advance } = harness();
  approvals.hook(submit);
  approvals.hook(permission)?.(undefined);
  const old = approvals.record(path, row(ending))!;
  approvals.hook({ ...permission, tool_use_id: "fresh" });
  old();
  const sameTurn = approvals.record(path, row(ending))!;
  advance("next");
  approvals.hook({ ...submit, turn_id: "next" });
  sameTurn();
  expect(attention.discard).toHaveBeenCalledOnce();
  expect(attention.end).not.toHaveBeenCalled();
});

test("C-ATTN-02 a pending ending rechecks path and request freshness", () => {
  const { approvals, attention } = harness();
  approvals.hook(submit);
  const previousPath = approvals.record(path, row(ending))!;
  const replacement = "/replacement.jsonl";
  approvals.hook({ ...permission, hook_event_name: "PreToolUse", transcript_path: replacement });
  previousPath();
  const previousTimestamp = approvals.record(replacement, row(ending))!;
  attention.acceptsEndingAt.mockReturnValueOnce(false);
  previousTimestamp();
  expect(attention.end).not.toHaveBeenCalled();
});

test("C-ATTN-02 a Stop cannot clear a hold once the ledger has admitted another root", () => {
  const { approvals, attention, advance } = harness();
  approvals.hook(submit);
  const finish = approvals.hook(stop)!;
  advance("successor");
  expect(finish(undefined)).toBe(false);
  expect(attention.end).not.toHaveBeenCalled();
});

test.each([
  true,
  false,
])("C-ATTN-02 the rollout ending preserves one owning Stop (successor admitted: %s)", (hasSuccessor) => {
  const early = {
    holdsInput: false,
    hook: vi.fn<EarlyRequests["hook"]>(),
    observeHookPath: vi.fn<EarlyRequests["observeHookPath"]>(),
    captureEnding: vi.fn<EarlyRequests["captureEnding"]>(),
    discardHoldsIfAllMatchStop: vi.fn<EarlyRequests["discardHoldsIfAllMatchStop"]>(),
  } satisfies EarlyRequests;
  const { approvals, attention, advance } = harness(true, early);
  approvals.hook(submit);
  const owner = approvals.hook(stop)!;
  const duplicate = approvals.hook(stop)!;
  approvals.record(path, row(ending))!();
  if (hasSuccessor) advance("successor");
  expect(owner(undefined)).toBe(true);
  expect(duplicate(undefined)).toBe(false);
  expect(early.discardHoldsIfAllMatchStop).toHaveBeenCalledTimes(hasSuccessor ? 0 : 1);
  expect(attention.end).toHaveBeenLastCalledWith("transcript", true, "rollout_turn_ended");
});

test("C-ATTN-02 only an attributable completed command can match a Bash invocation", () => {
  const { approvals, attention } = harness();
  approvals.hook(submit);
  const item = { type: "CommandExecution", id: "tool", status: "completed" };
  const payload = { type: "item_completed", turn_id: "turn", thread_id: "native", item };
  approvals.record("/foreign", row(payload));
  approvals.record(path, row({ ...payload, thread_id: undefined }));
  approvals.record(path, row({ ...payload, type: "item_started" }));
  approvals.record(path, row({ ...payload, item: "malformed" }));
  approvals.record(path, row({ ...payload, item: { ...item, type: "UserMessage" } }));
  approvals.record(path, row({ ...payload, item: { ...item, status: "in_progress" } }));
  expect(attention.complete).not.toHaveBeenCalled();
  approvals.record(path, row(payload));
  approvals.record(path, row({ ...payload, item: { ...item, status: "failed" } }));
  expect(attention.complete).toHaveBeenCalledTimes(2);
  expect(attention.complete).toHaveBeenLastCalledWith(
    JSON.stringify(["Bash", "tool"]),
    "transcript",
    Date.parse(timestamp),
  );
});

test("C-ATTN-02 malformed hook paths do not replace an authenticated rollout path", () => {
  const { approvals, attention } = harness();
  approvals.hook(submit);
  approvals.hook({ ...submit, transcript_path: 42 });
  approvals.hook({ ...permission, transcript_path: {} })?.(undefined);
  const finish = approvals.hook({ ...stop, transcript_path: false });
  approvals.record(path, row({ ...ending, turn_attribution: { parent_turn_id: "parent" } }))?.();
  expect(attention.end).not.toHaveBeenCalled();
  approvals.record(path, row(ending))?.();
  expect(attention.end).toHaveBeenCalledExactlyOnceWith("transcript", true, "rollout_turn_ended");
  expect(finish?.(undefined)).toBe(true);
});

test("C-ATTN-02 an unmatched Stop respects a published permission", () => {
  const { approvals } = harness();
  const stopOther = { ...stop, turn_id: "other" };
  expect(approvals.hook(stopOther)?.(undefined)).toBe(false);
});

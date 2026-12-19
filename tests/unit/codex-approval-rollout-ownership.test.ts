/** Codex rollout permission receipts must belong to the current root turn (C-ATTN-02). */
import { expect, test, vi } from "vitest";
import { EarlyPermissionHooks } from "../../src/codex/session/approval/early-hooks.ts";
import { CodexApprovals } from "../../src/codex/session/approval/index.ts";
import { CodexNativeTurns } from "../../src/codex/session/native-turns.ts";
import type { PermissionAttention } from "../../src/runtime/session/permission-attention.ts";
import { SubmissionLedger } from "../../src/runtime/session/submission-ledger.ts";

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

function harness(tracksTurnEnd = true) {
  const ledger = new SubmissionLedger();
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
    new EarlyPermissionHooks(ledger, new CodexNativeTurns(ledger)),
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

test("C-ATTN-02 the rollout ending preserves one already-owning Stop boundary", () => {
  const { approvals, attention } = harness();
  approvals.hook(submit);
  const owner = approvals.hook(stop)!;
  const duplicate = approvals.hook(stop)!;
  approvals.record(path, row(ending))!();
  expect(owner(undefined)).toBe(true);
  expect(duplicate(undefined)).toBe(false);
  expect(attention.end).toHaveBeenLastCalledWith("transcript", true, "rollout_turn_ended");
});

test("C-ATTN-02 only an attributable completed command can match a Bash invocation", () => {
  const { approvals, attention } = harness();
  approvals.hook(submit);
  const item = { type: "CommandExecution", id: "tool", status: "completed" };
  const payload = { type: "item_completed", turn_id: "turn", thread_id: "native", item };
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

test("C-ATTN-02 early hooks retain the 64 most recent eligible turn IDs", () => {
  const ledger = new SubmissionLedger();
  const turns = new CodexNativeTurns(ledger);
  const hooks = new EarlyPermissionHooks(ledger, turns);
  const remember = (turn_id: string, name = path) => hooks.observe({ ...submit, turn_id }, name);
  turns.disown("retired");
  for (let i = 0; i < 64; i++) remember(String(i));
  remember("0", "/updated");
  remember("64", "/new");
  remember("retired");
  remember(" ");
  remember("x".repeat(129));
  expect(hooks.take("native", "0")?.path).toBe("/updated");
  expect(hooks.take("native", "1")).toBeUndefined();
  expect(hooks.take("native", "2")?.path).toBe(path);
  expect(hooks.take("native", "64")?.path).toBe("/new");
  expect(hooks.take("native", "64")).toBeUndefined();
  expect(hooks.take("foreign", "3")).toBeUndefined();
});

test("C-ATTN-02 early hooks follow physical Enters across successful and failed writes", async () => {
  const ledger = new SubmissionLedger();
  const hooks = new EarlyPermissionHooks(ledger, new CodexNativeTurns(ledger));
  const remember = (turn_id: string) => hooks.observe({ ...submit, turn_id }, path);
  await ledger.forwardEnter(() => remember("first"));
  await expect(
    ledger.forwardEnter(() => {
      remember("failed");
      throw new Error("write failed");
    }),
  ).rejects.toThrow("write failed");
  expect(hooks.take("native", "failed")).toBeUndefined();
  ledger.admitNativeStart(ledger.current);
  expect(hooks.take("native", "first")?.path).toBe(path);
  remember("old");
  await ledger.forwardEnter(() => {});
  expect(hooks.take("native", "old")).toBeUndefined();
});

test("C-ATTN-02 a newer submit path supersedes an early hook path", () => {
  const { approvals, advance } = harness();
  advance("earlier");
  approvals.hook({ ...permission, hook_event_name: "PreToolUse" });
  advance("turn");
  approvals.hook({ ...submit, transcript_path: "/updated" });
  expect(approvals.record(path, row(ending))).toBeUndefined();
  expect(approvals.record("/updated", row(ending))).toBeTypeOf("function");
});

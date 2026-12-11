/** Codex permission evidence belongs to its own in-flight caller, turn and tool (C-ATTN-01/02). */
import { onTestFinished, vi } from "vitest";
import { CodexApprovals } from "../../src/codex/session/approval.ts";
import { AttentionWatcher } from "../../src/core/attention.ts";
import { observeAttention, withBlockingRules } from "../../src/core/rendered-observers.ts";
import { readScreenFacts, type ScreenFactTable } from "../../src/core/screen-facts.ts";
import { TurnStateWatcher } from "../../src/core/turn-state.ts";
import type { ElwoodSessionStatus, ElwoodStatusEvidence } from "../../src/core/types.ts";
import { PermissionAttention } from "../../src/runtime/session/permission-attention.ts";
import { StopCompletion } from "../../src/runtime/session/stop-completion.ts";
import { decideStatus } from "../../src/runtime/status-evidence.ts";
import { attachPtyTerminal } from "../../src/terminal/headless.ts";
import { FakePty } from "./fake-pty.ts";

export const base = {
  cwd: "/project",
  session_id: "thread",
  turn_id: "t",
  transcript_path: "/rollout",
};
export const bash = { ...base, tool_name: "Bash", tool_input: { command: "pwd" } } as const;
export const stop = { ...base, hook_event_name: "Stop", stop_hook_active: false } as const;
export const prompt = { ...base, hook_event_name: "UserPromptSubmit", prompt: "inspect" } as const;
export const item = (id: string | undefined, status = "declined") => ({
  type: "item_completed",
  thread_id: "thread",
  turn_id: "t",
  item: { type: "CommandExecution", id, status },
});
export const end = { type: "turn_aborted", turn_id: "t", thread_id: "thread" };
/** Build a native rollout row from a payload and an epoch timestamp in milliseconds. */
export const record = (payload: unknown, timestampMs = Date.now()) => ({
  type: "event_msg",
  timestamp: new Date(timestampMs).toISOString(),
  payload,
});

/** Run hook and rollout transitions against a running fake PTY with the current native thread. */
export function approvalHarness() {
  const size = { cols: 90, rows: 24 };
  const pty = new FakePty({ command: "codex", cwd: "/project", args: [], env: {}, size });
  const terminal = attachPtyTerminal(size, pty, () => {});
  onTestFinished(() => terminal.dispose());
  const session = {
    status: "running" as ElwoodSessionStatus,
    inputBlocking: false,
    closing: new AbortController(),
    terminal,
    submitEvidence(kind: ElwoodStatusEvidence, workingVisible = false) {
      const decision = decideStatus(this.status, kind, { workingVisible });
      if (decision.to) this.status = decision.to;
      return decision;
    },
  };
  const table: ScreenFactTable = { agent: "codex", rules: [], verifiedAgainst: "fixture" };
  const observers = {
    table,
    agent: table.agent,
    elwoodSessionId: "elwood",
    attention: new AttentionWatcher(),
    turn: new TurnStateWatcher(),
    emitActivity: vi.fn(),
  };
  const stopCompletion = new StopCompletion(session);
  const attention = new PermissionAttention(
    Object.assign(session, { stopCompletion }),
    observers,
    "approval",
  );
  let nativeId = "thread";
  const tracker = new CodexApprovals(attention, () => nativeId);
  const request = (id?: string) =>
    tracker.hook({ ...bash, hook_event_name: "PermissionRequest" }, id)!;
  const paint = (state: "blank" | "working" | "composer" | "gate", idle = true) => {
    const empty = readScreenFacts(table, { text: "", title: "" });
    const reading =
      state === "gate"
        ? withBlockingRules(empty, ["other-dialog"])
        : {
            ...empty,
            facts: {
              ...empty.facts,
              working_visible: state === "working",
              composer_visible: state === "composer",
            },
          };
    observeAttention(
      observers,
      attention.observeScreen(reading, () => idle),
      session,
    );
  };
  const append = (payload: unknown, timestampMs?: number) =>
    tracker.record(base.transcript_path, record(payload, timestampMs))?.();
  return {
    terminal,
    pty,
    session,
    attention,
    tracker,
    request,
    paint,
    append,
    stopCompletion,
    switchThread: () => {
      nativeId = "other";
    },
  };
}

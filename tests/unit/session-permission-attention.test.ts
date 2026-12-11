/** Human permission ownership across native and screen evidence (PRD §5.3, C-ATTN-01/02). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ElwoodAgentKind } from "../../src/core/activity/index.ts";
import { AttentionWatcher, blockingRuleIds } from "../../src/core/attention.ts";
import { observeAttention, withBlockingRules } from "../../src/core/rendered-observers.ts";
import { readScreenFacts, type ScreenFactTable } from "../../src/core/screen-facts.ts";
import { TurnStateWatcher } from "../../src/core/turn-state.ts";
import type {
  ClaudeEventMap,
  ElwoodSessionStatus,
  ElwoodStatusEvidence,
} from "../../src/core/types.ts";
import { TypedEmitter } from "../../src/events/emitter.ts";
import { createSessionPermissionAttention } from "../../src/runtime/session/permission-attention.ts";
import { decideStatus } from "../../src/runtime/status-evidence.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function harness(agent: ElwoodAgentKind = "claude", bind = true) {
  const table: ScreenFactTable = { agent, rules: [], verifiedAgainst: "fixture" };
  const events = new TypedEmitter<ClaudeEventMap>();
  const statuses: ElwoodSessionStatus[] = ["running"];
  const session = {
    status: "running" as ElwoodSessionStatus,
    submitEvidence: (kind: ElwoodStatusEvidence, workingVisible = false) => {
      const decision = decideStatus(session.status, kind, { workingVisible });
      if (decision.to) {
        session.status = decision.to;
        statuses.push(decision.to);
      }
      return decision;
    },
    closing: new AbortController(),
    inputBlocking: false,
  };
  const observers = {
    agent,
    table,
    elwoodSessionId: "elwood",
    emitActivity: vi.fn(),
    turn: new TurnStateWatcher(),
    attention: new AttentionWatcher(),
  };
  const permission = createSessionPermissionAttention(agent, () => "native", events, session);
  if (bind) permission.bind(observers);
  const hook = (name: string, toolId?: string) =>
    permission.requests.beginHook(agent, {
      hook_event_name: name,
      session_id: "native",
      prompt_id: "turn",
      turn_id: "turn",
      transcript_path: "path",
      tool_name: "Bash",
      tool_use_id: toolId,
      tool_input: { command: "pwd" },
    });
  hook("UserPromptSubmit");
  const permissionLabel = agent === "claude" ? "claude-permission-dialog" : "codex-approval-dialog";
  const paint = (state: "permission" | "foreign" | "composer" | "working" | "blank") => {
    const empty = readScreenFacts(table, { text: "", title: "" });
    const reading =
      state === "permission" || state === "foreign"
        ? withBlockingRules(empty, [state === "permission" ? permissionLabel : "foreign"])
        : {
            ...empty,
            facts: {
              ...empty.facts,
              composer_visible: state === "composer",
              working_visible: state === "working",
            },
          };
    const projected = permission.observeScreen(reading);
    observeAttention(observers, projected, session);
    return blockingRuleIds(projected);
  };
  return {
    events,
    session,
    statuses,
    hook,
    paint,
    observers,
    permissionLabel,
    show: (toolId: string) => {
      hook("PreToolUse", toolId);
      hook("PermissionRequest", toolId)!(undefined, true);
    },
    complete: (toolId: string) => hook("PostToolUse", toolId),
  };
}

test("C-ATTN-02 an old menu's disappearance cannot resolve its hidden successor", () => {
  const { show, complete, paint, session, statuses, permissionLabel, observers } = harness("codex");
  show("a");
  expect(session.inputBlocking).toBe(true);
  expect(observers.emitActivity.mock.lastCall?.[0]).toMatchObject({
    source: "hook",
    label: permissionLabel,
  });
  paint("permission");
  complete("a");
  show("b");
  expect(paint("working")).toEqual([permissionLabel]);
  expect(session.status).toBe("blocked");
  expect(statuses).toEqual(["running", "blocked"]);
  complete("b");
  expect(session.status).toBe("running");
});

test("C-ATTN-02 an unrelated screen hold survives a partial redraw and native tool completion", () => {
  const { show, complete, paint, session, statuses } = harness();
  show("tool");
  paint("foreign");
  paint("blank");
  complete("tool");
  expect(session.inputBlocking).toBe(true);
  expect(session.status).toBe("blocked");
  expect(statuses).toEqual(["running", "blocked"]);
  paint("composer");
  expect(session.status).toBe("ready");
});

test.each([
  ["composer", "ready"],
  ["working", "running"],
] as const)("C-ATTN-02 a captured permission releases to %s (%s)", (clearance, expected) => {
  const { show, paint, session, statuses } = harness();
  show("a");
  paint("permission");
  paint("blank");
  expect(session.status).toBe("blocked");
  expect(paint(clearance)).toEqual([]);
  expect(session.status).toBe(expected);
  expect(statuses).toEqual(["running", "blocked", expected]);
});

test("C-ATTN-02 an already-painted anonymous permission cannot retire a later hook owner", () => {
  const { show, complete, paint, session, permissionLabel, observers } = harness();
  paint("permission");
  show("a");
  expect(observers.emitActivity).toHaveBeenCalledTimes(1);
  expect(paint("working")).toEqual([permissionLabel]);
  complete("a");
  expect(session.status).toBe("running");
});

test("C-ATTN-01 an unbound observer and a closed session ignore new hook evidence", () => {
  const unbound = harness("claude", false);
  unbound.show("first");
  expect(unbound.session.inputBlocking).toBe(false);
  expect(unbound.session.status).toBe("running");

  const { show, session, hook, observers } = harness();
  const pending = hook("PermissionRequest", "pending")!;
  session.closing.abort();
  pending(undefined, true);
  show("late");
  expect(session.inputBlocking).toBe(false);
  expect(observers.emitActivity).not.toHaveBeenCalled();
});

test("C-ATTN-02 ordinary Stop releases to running while the canonical turn-end check is pending", () => {
  const { show, session, statuses, hook } = harness();
  show("a");
  hook("Stop")!(undefined, true);
  expect(statuses).toEqual(["running", "blocked", "running"]);
  expect(session.inputBlocking).toBe(false);
  session.submitEvidence("hook_turn_ended");
  expect(session.status).toBe("ready");
});

test("C-ATTN-02 StopFailure retires its permission and reports canonical turn-end evidence", () => {
  const { show, session, statuses, hook } = harness();
  show("a");
  const submit = vi.spyOn(session, "submitEvidence");
  hook("StopFailure")!(undefined, true);
  expect(submit.mock.calls).toEqual([["blocking_prompt_cleared", true], ["hook_turn_ended"]]);
  expect(statuses).toEqual(["running", "blocked", "running", "ready"]);
});

test("C-ATTN-02 native turn-aborted receipt retires a hidden Codex permission directly to ready", () => {
  const { show, session, events, statuses } = harness("codex");
  show("a");
  events.emit("activity", {
    agent: "codex",
    elwoodSessionId: "elwood",
    transcriptPath: "path",
    label: "turn_aborted",
    source: "transcript",
    kind: "other",
    raw: {
      type: "event_msg",
      timestamp: new Date().toISOString(),
      payload: { type: "turn_aborted", turn_id: "turn", thread_id: "native" },
    },
  });
  expect(session.inputBlocking).toBe(false);
  expect(statuses).toEqual(["running", "blocked", "ready"]);
});

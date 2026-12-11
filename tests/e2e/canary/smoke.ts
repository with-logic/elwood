/** Required host decisions in the real survey recording (PRD §12, C-E2E-57). */
import { isRecord } from "../../../src/core/predicates.ts";
import type { SurveyEntry } from "../survey/entry.ts";
import type { CanaryCase } from "./cases.ts";

/** Match ordered observations so a startup status cannot satisfy a later turn. */
function requireSequence(entries: readonly SurveyEntry[], ...expected: string[]): void {
  let next = 0;
  for (const entry of entries) {
    if (`${entry.source}/${entry.name}` !== expected[next]) continue;
    next++;
    if (next === expected.length) return;
  }
  throw new Error(`Missing canary observation: ${expected[next]}`);
}

const send = "step/send prompt";
const ready = "status/ready";
const pressEscape = "step/press Escape";

function completedTurn(agent: CanaryCase["agent"], entries: readonly SurveyEntry[]): void {
  requireSequence(entries, ready, send, "status/running", "hook/Stop", ready);
  requireSequence(entries, send, "hook/UserPromptSubmit", "activity/assistant_message");
  if (agent === "codex") {
    requireSequence(entries, send, "log/event_msg/task_started", "log/event_msg/task_complete");
  } else {
    requireSequence(entries, send, "log/assistant");
  }
}

/**
 * The record-only survey accepts soft timeouts. Its certification subset must actually show
 * the expected host decisions. An interrupted Claude turn need not fire Stop. Dialog and status
 * notifications can arrive in either order, so both must occur within the interaction window.
 */
export function verifyDecisions(item: CanaryCase, entries: readonly SurveyEntry[]): void {
  switch (item.scenario) {
    case "plain-turn":
      completedTurn(item.agent, entries);
      break;
    case "resume": {
      const resumed = entries.findIndex((e) => e.source === "step" && e.name === "resume");
      if (resumed < 0) throw new Error("Missing canary resume");
      completedTurn(item.agent, entries.slice(0, resumed));
      completedTurn(item.agent, entries.slice(resumed + 1));
      break;
    }
    case "esc-interrupt":
      requireSequence(entries, send, "hook/PreToolUse", pressEscape, ready);
      break;
    case "ask-user-question":
    case "interrupted-question": {
      const answer = item.agent === "claude" ? "step/answer by keys" : pressEscape;
      requireSequence(entries, send, "question/raised", answer, "question/closed");
      requireSequence(entries, send, "status/blocked", answer, ready);
      break;
    }
    case "permission":
    case "approval":
      requireSequence(entries, send, "hook/PermissionRequest", pressEscape);
      requireSequence(entries, send, "status/blocked", pressEscape, ready);
      break;
    case "startup-trust": {
      requireSequence(entries, "dialog/raised", "step/answer trust", "dialog/closed");
      requireSequence(entries, "status/blocked", "step/answer trust", ready);
      const after = entries.find((e) => e.source === "step" && e.name === "trust state after");
      const trusted =
        isRecord(after?.detail) &&
        (item.agent === "claude"
          ? after.detail["trustAccepted"] === true
          : after.detail["trustLevel"] === "trusted");
      if (!trusted) throw new Error("The CLI did not persist the accepted workspace trust");
      break;
    }
    case "model-and-effort": {
      const result = entries.find((e) => e.source === "step" && e.name === "models used");
      if (!isRecord(result?.detail) || result.detail["count"] !== 2) {
        throw new Error("The session log did not confirm two distinct models");
      }
      break;
    }
  }
}

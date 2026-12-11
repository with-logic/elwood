/** Required host decisions in the real survey recording (PRD §12, C-E2E-57). */
import { CanaryCheckFailure, type ExpectedSignal } from "../../../scripts/canary/stages.ts";
import { isRecord } from "../../../src/core/predicates.ts";
import type { SurveyEntry, SurveyStep } from "../survey/entry.ts";
import type { CanaryCase } from "./cases.ts";

/** Match ordered observations so a startup status cannot satisfy a later turn. */
function requireSequence(entries: readonly SurveyEntry[], ...expected: ExpectedSignal[]): void {
  let next = 0;
  for (const entry of entries) {
    if (`${entry.source}/${entry.name}` !== expected[next]) continue;
    next++;
    if (next === expected.length) return;
  }
  const missing = expected[next];
  if (missing) throw new CanaryCheckFailure(`decision smoke: missing ${missing}`);
}

const send = "step/send prompt";
const ready = "status/ready";
const pressEscape = "step/press Escape";

function completedTurn(agent: CanaryCase["agent"], entries: readonly SurveyEntry[]): void {
  requireSequence(entries, ready, send, "status/running", ready);
  requireSequence(entries, send, "status/running", "hook/Stop");
  requireSequence(entries, send, "hook/UserPromptSubmit", "activity/assistant_message");
  if (agent === "codex") {
    requireSequence(entries, send, "log/event_msg/task_started", "log/event_msg/task_complete");
  } else {
    requireSequence(entries, send, "log/assistant");
  }
}

/** Only a live blocking request present at the native answer can close in response to it. */
function requireBlockingQuestion(
  entries: readonly SurveyEntry[],
  item: CanaryCase,
  answer: `step/${Extract<SurveyStep, "answer by keys" | "press Escape">}`,
) {
  const open = new Set<string>();
  let answered = false;
  const prompt = entries.findIndex((e) => e.source === "step" && e.name === "send prompt");
  if (prompt < 0) throw new CanaryCheckFailure("decision smoke: missing step/send prompt");
  for (const e of entries.slice(prompt + 1)) {
    if (`${e.source}/${e.name}` === answer) answered = true;
    if (e.source !== "question" || !isRecord(e.detail)) continue;
    const request = e.detail["request"];
    if (!isRecord(request) || request["agent"] !== item.agent || request["delivery"] !== "blocking")
      continue;
    const id = request["id"];
    if (typeof id !== "string" || !id) continue;
    if (e.name === "raised" && !answered) open.add(id);
    if (e.name === "closed" && open.delete(id) && answered) return;
  }
  throw new CanaryCheckFailure(
    "decision smoke: blocking question/raised and question/closed did not match",
  );
}

/** The model scenario requests low effort on Claude and switches Codex from medium to low. */
function requireModelEffort(entries: readonly SurveyEntry[], agent: CanaryCase["agent"]): void {
  const switched = entries.findIndex(
    (e) => e.source === "step" && e.name === "type /model with an argument",
  );
  // The public picker smoke runs after the two model-backed turns. Its own log
  // records must not stand in for evidence from the survey's switched turn.
  const recorded = entries.findIndex((e) => e.source === "step" && e.name === "models used");
  const hasEffort = (span: readonly SurveyEntry[], level: "low" | "medium") =>
    span.some((e) => {
      if (e.source !== "log" || !isRecord(e.detail)) return false;
      if (agent === "claude") return e.name === "assistant" && e.detail["effort"] === level;
      const payload = e.detail["payload"];
      return e.name === "turn_context" && isRecord(payload) && payload["effort"] === level;
    });
  const recordedSwitch = switched >= 0 && recorded > switched;
  const initialEffort = hasEffort(
    entries.slice(0, switched),
    agent === "claude" ? "low" : "medium",
  );
  const switchedEffort = hasEffort(entries.slice(switched + 1, recorded), "low");
  if (!(recordedSwitch && initialEffort && switchedEffort)) {
    throw new CanaryCheckFailure("decision smoke: model effort not confirmed");
  }
}

/** Confirm the startup race and that the real plain turn starts in restored Default mode. */
export function verifyDefaultTurn(entries: readonly SurveyEntry[]): void {
  const prompt = entries.findIndex((e) => `${e.source}/${e.name}` === send);
  const startup = entries
    .slice(0, prompt)
    .find((e) => e.source === "step" && e.name === "configured Codex startup");
  if (!isRecord(startup?.detail) || startup.detail["sawDefault"] !== true)
    throw new CanaryCheckFailure("decision smoke: configured Codex startup");
  const turn = entries.find(
    (e, i) => i > prompt && `${e.source}/${e.name}` === "log/event_msg/task_started",
  );
  const payload = isRecord(turn?.detail) ? turn.detail["payload"] : undefined;
  if (prompt < 0 || !isRecord(payload) || payload["collaboration_mode_kind"] !== "default")
    throw new CanaryCheckFailure("decision smoke: Codex turn did not start in Default mode");
}

/** Before the next prompt, resume can leave startup exactly once and cannot open a turn. */
function requireQuietCodexResume(entries: readonly SurveyEntry[]): void {
  const prompt = entries.findIndex((e) => `${e.source}/${e.name}` === send);
  const statuses = entries
    .slice(0, prompt)
    .filter((e) => e.source === "status" && (e.name === "running" || e.name === "ready"));
  const first = statuses[0];
  const resumedAtRunning =
    first?.name === "running" &&
    isRecord(first.detail) &&
    first.detail["evidence"] === "startup_usable" &&
    first.detail["replayed"] === true;
  const expectedIndex = resumedAtRunning ? 1 : 0;
  if (statuses.length !== expectedIndex + 1 || statuses[expectedIndex]?.name !== "ready")
    throw new CanaryCheckFailure("decision smoke: phantom turn on Codex resume");
}

/**
 * The record-only survey accepts soft timeouts. Its certification subset must actually show
 * the expected host decisions. An interrupted Claude turn need not fire Stop. Dialog and status
 * notifications can arrive in either order, so both must occur within the interaction window.
 */
export function verifyDecisions(item: CanaryCase, entries: readonly SurveyEntry[]): void {
  const scenario = item.scenario;
  switch (scenario) {
    case "plain-turn":
      completedTurn(item.agent, entries);
      break;
    case "resume": {
      const resumed = entries.findIndex((e) => e.source === "step" && e.name === "resume");
      if (resumed < 0) throw new CanaryCheckFailure("decision smoke: missing step/resume");
      completedTurn(item.agent, entries.slice(0, resumed));
      const afterResume = entries.slice(resumed + 1);
      completedTurn(item.agent, afterResume);
      if (item.agent === "codex") requireQuietCodexResume(afterResume);
      break;
    }
    case "esc-interrupt":
      requireSequence(entries, send, "hook/PreToolUse", pressEscape, ready);
      break;
    case "ask-user-question":
    case "interrupted-question": {
      const answer = item.agent === "claude" ? "step/answer by keys" : pressEscape;
      requireBlockingQuestion(entries, item, answer);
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
      if (!trusted) throw new CanaryCheckFailure("decision smoke: workspace trust not persisted");
      break;
    }
    case "model-and-effort": {
      requireModelEffort(entries, item.agent);
      const result = entries.find((e) => e.source === "step" && e.name === "models used");
      if (!isRecord(result?.detail) || result.detail["count"] !== 2) {
        throw new CanaryCheckFailure("decision smoke: model change not confirmed in session log");
      }
      break;
    }
    case "tool-call":
    case "rejected-turn":
    case "background-command":
    case "idle-escape":
      // The recording contract covers these scenarios without an additional decision check.
      break;
    default:
      throw new Error(`Unknown canary scenario: ${scenario satisfies never}`);
  }
}

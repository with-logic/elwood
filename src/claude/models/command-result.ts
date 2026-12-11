/** Recognize Claude's linked, session-only /model command and its native result (PRD §5.3, C-API-24). */

import { isRecord } from "../../core/predicates.ts";
import { type ClaudeReasoningEffort, claudeReasoningEfforts } from "../../core/reasoning-effort.ts";
import { claudePromptId } from "../hooks/prompt-id.ts";
import { claudeFamilyAlias, claudeModelSelector } from "./selector.ts";

export type ModelCommandResult = "applied" | "rejected";
const command =
  /^<command-name>\/model<\/command-name>\s*<command-message>model<\/command-message>\s*<command-args><\/command-args>$/;
const applied = new RegExp(
  "^<local-command-stdout>Set model to `([^`\\r\\n]+)` for this session only(?: with `(" +
    claudeReasoningEfforts.join("|") +
    ")` effort)?</local-command-stdout>$",
);
const kept = /^<local-command-stdout>Kept model as `[^`\r\n]+`<\/local-command-stdout>$/;

function keptPreviousModel(row: Readonly<Record<string, unknown>>): boolean {
  const run = row["commandRun"];
  return (
    row["type"] === "system" &&
    row["subtype"] === "local_command" &&
    isRecord(run) &&
    run["command"] === "model" &&
    run["args"] === "" &&
    typeof row["content"] === "string" &&
    kept.test(row["content"])
  );
}

function localMessage(row: Readonly<Record<string, unknown>>): string | undefined {
  const message = row["message"];
  if (
    row["type"] === "user" &&
    row["rowSource"] === "local" &&
    isRecord(message) &&
    message["role"] === "user" &&
    typeof message["content"] === "string"
  )
    return message["content"];
  return undefined;
}

function selectionResult(
  requested: string,
  content: string,
  effort: ClaudeReasoningEffort | undefined,
): ModelCommandResult | undefined {
  if (kept.test(content)) return "rejected";
  const match = applied.exec(content);
  if (match === null) return;
  const label = match[1] as string;
  if (effort !== undefined && match[2] !== undefined && effort !== match[2]) return "rejected";
  const selected = claudeModelSelector(label) ?? label.toLowerCase();
  // Older catalogs display a family alias, while stdout names the concrete model.
  const family = claudeFamilyAlias.exec(requested);
  const sameFamily =
    family !== null &&
    selected.startsWith(`claude-${family[1]}-`) &&
    selected.endsWith("[1m]") === requested.endsWith("[1m]");
  // Claude identifies the resolved model explicitly when the picker applied Default.
  const appliedDefault = requested === "default" && /^\S.* \(default\)$/.test(label);
  if (requested === selected || sameFamily || appliedDefault)
    return effort === undefined || match[2] === effort ? "applied" : undefined;
  // An unmarked concrete model does not identify a Default selection.
  return requested === "default" ? undefined : "rejected";
}

/** One observer per selection. It pairs command and result rows; undefined means this row is inconclusive. */
export function createClaudeModelResultObserver(
  nativeSessionId: string,
  target: string,
  effort?: ClaudeReasoningEffort,
) {
  const requested = claudeModelSelector(target) ?? target.toLowerCase();
  let pending: { uuid: string; prompt: string } | undefined;
  return (row: unknown): ModelCommandResult | undefined => {
    if (!isRecord(row) || row["sessionId"] !== nativeSessionId || row["isSidechain"] !== false)
      return;
    if (keptPreviousModel(row)) return "rejected";
    const content = localMessage(row);
    if (content === undefined) return;
    const prompt = claudePromptId(row["promptId"]);
    const uuid = claudePromptId(row["uuid"]);
    if (command.test(content) && uuid !== undefined && prompt !== undefined) {
      pending = { uuid, prompt };
      return;
    }
    if (pending === undefined || pending.prompt !== prompt || row["parentUuid"] !== pending.uuid)
      return;
    pending = undefined;
    return selectionResult(requested, content, effort);
  };
}

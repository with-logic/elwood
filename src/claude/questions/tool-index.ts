/** Index live Claude questions by their canonical tool-use ID for result correlation (PRD §5.10). */
import { claudePromptId, claudePromptIdsCompatible } from "../hooks/prompt-id.ts";
import type { Candidate } from "./candidate.ts";

// Once the history overflows, only another closure path (turn end, idle recovery) is authoritative.
const maxRetiredPairs = 1_024;
const maxIdentifierLength = 1_024;

export class ClaudeQuestionToolIndex {
  private readonly calls = new Map<string, Set<Candidate>>();
  private retired: Map<string, Set<string | undefined>> | undefined = new Map();
  private retiredPairs = 0;

  record(candidate: Candidate): void {
    const toolUseId = candidate.preToolUseId ?? candidate.permissionRequestToolUseId;
    if (toolUseId === undefined) return;
    // PreToolUse can arrive after a differently identified provisional permission.
    if (
      candidate.permissionRequestToolUseId !== undefined &&
      candidate.permissionRequestToolUseId !== toolUseId
    )
      this.removeFrom(candidate.permissionRequestToolUseId, candidate);
    const group = this.calls.get(toolUseId) ?? new Set<Candidate>();
    group.add(candidate);
    this.calls.set(toolUseId, group);
  }

  remove(candidate: Candidate): void {
    const toolUseId = candidate.preToolUseId ?? candidate.permissionRequestToolUseId;
    if (toolUseId !== undefined) this.removeFrom(toolUseId, candidate);
  }

  private removeFrom(toolUseId: string, candidate: Candidate): void {
    const group = this.calls.get(toolUseId);
    if (!group?.delete(candidate)) return;
    if (group.size === 0) this.calls.delete(toolUseId);
    if (!this.retired) return;
    const promptId = candidate.promptId;
    const turns = this.retired.get(toolUseId) ?? new Set<string | undefined>();
    if (turns.has(promptId)) return;
    if (
      this.retiredPairs === maxRetiredPairs ||
      toolUseId.length > maxIdentifierLength ||
      (promptId?.length ?? 0) > maxIdentifierLength
    ) {
      this.retired = undefined;
      return;
    }
    turns.add(promptId);
    this.retired.set(toolUseId, turns);
    this.retiredPairs++;
  }

  /** Reuse across turns is safe only when the result has exactly one compatible owner. */
  find(toolUseId: string, promptId: unknown): Candidate | undefined {
    if (!this.retired) return undefined;
    const turnId = claudePromptId(promptId);
    const priorTurns = this.retired.get(toolUseId);
    if (priorTurns && (turnId === undefined || priorTurns.has(turnId) || priorTurns.has(undefined)))
      return undefined;
    let match: Candidate | undefined;
    for (const candidate of this.calls.get(toolUseId) ?? []) {
      if (!claudePromptIdsCompatible(turnId, candidate.promptId)) continue;
      if (match) return undefined;
      match = candidate;
    }
    if (priorTurns && match?.promptId !== turnId) return undefined;
    return match;
  }

  clear(): void {
    this.calls.clear();
    this.retired = new Map();
    this.retiredPairs = 0;
  }
}

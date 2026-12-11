/** Index live Claude questions by their canonical tool-use ID for result correlation (PRD §5.10). */
import { claudePromptIdsCompatible } from "../hooks/prompt-id.ts";
import type { Candidate } from "./candidate.ts";

export class ClaudeQuestionToolIndex {
  private readonly calls = new Map<string, Set<Candidate>>();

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
    if (group?.delete(candidate) && group.size === 0) this.calls.delete(toolUseId);
  }

  /** Reuse across turns is safe only when the result has exactly one compatible owner. */
  find(toolUseId: string, promptId: unknown): Candidate | undefined {
    let match: Candidate | undefined;
    for (const candidate of this.calls.get(toolUseId) ?? []) {
      if (!claudePromptIdsCompatible(promptId, candidate.promptId)) continue;
      if (match) return undefined;
      match = candidate;
    }
    return match;
  }

  clear(): void {
    this.calls.clear();
  }
}

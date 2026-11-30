/** Bound native turn IDs and retired Claude prompt evidence (PRD §5.4, C-API-70/C-API-71). */
import { createHash } from "node:crypto";

const maxNativeTurnIds = 1_024;
const maxNativeTurnIdCodeUnits = 128;
const maxRetiredPrompts = 64;

export class PromptSubmissionHistory {
  private readonly turnIds = new Map<string, "live" | "replay">();
  private readonly retired = new Set<string>();

  recordTurnId(turnId: string, replayed = false) {
    const prior = this.turnIds.get(turnId);
    if (prior === undefined) {
      const validId = turnId.length > 0 && turnId.length <= maxNativeTurnIdCodeUnits;
      if (!validId || this.turnIds.size >= maxNativeTurnIds)
        return replayed ? undefined : "invalid";
      if (replayed) this.turnIds.set(turnId, "replay");
    }
    if (replayed) return undefined;
    this.turnIds.set(turnId, "live");
    // The first visible hook on a replay-only ID cannot retire an ordinary draft.
    return prior ?? "new";
  }

  /** Retain replay evidence for the session. An overflow ends association instead of evicting it. */
  retirePrompt(text: string): boolean {
    this.retired.add(digest(text));
    return this.retired.size <= maxRetiredPrompts;
  }

  hasRetiredPrompt(text: string): boolean {
    return this.retired.size > 0 && this.retired.has(digest(text));
  }

  clear(): void {
    this.turnIds.clear();
    this.retired.clear();
  }
}

function digest(text: string): string {
  return createHash("sha256").update(text, "utf16le").digest("hex");
}

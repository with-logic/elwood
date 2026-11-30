/** Bound native turn IDs and retired Claude prompt evidence (PRD §5.4, C-API-70/C-API-71). */
import { createHash } from "node:crypto";

const maxNativeTurnIds = 1_024;
const maxNativeTurnIdCodeUnits = 128;
const maxRetiredPrompts = 64;

type TurnIdRecordResult = "new" | "live" | "replay" | "untrackable" | undefined;

export class PromptSubmissionHistory {
  private readonly turnIds = new Map<string, "live" | "replay">();
  private readonly retiredPromptDigests = new Set<string>();

  /**
   * Records a live ID and reports whether it is new or was seen live or as a replay.
   * An untrackable live ID is malformed or exceeds capacity. Replay observations return
   * undefined and record unseen, well-formed IDs when capacity remains.
   */
  recordTurnId(turnId: string, replayed = false): TurnIdRecordResult {
    const prior = this.turnIds.get(turnId);
    if (prior === undefined) {
      const validId = turnId.length > 0 && turnId.length <= maxNativeTurnIdCodeUnits;
      if (!validId || this.turnIds.size >= maxNativeTurnIds)
        return replayed ? undefined : "untrackable";
      if (replayed) this.turnIds.set(turnId, "replay");
    }
    if (replayed) return undefined;
    this.turnIds.set(turnId, "live");
    // The first visible hook on a replay-only ID cannot retire an ordinary draft.
    return prior ?? "new";
  }

  /** Retain replay evidence for the session. An overflow ends association instead of evicting it. */
  retirePrompt(normalizedPrompt: string): boolean {
    this.retiredPromptDigests.add(digest(normalizedPrompt));
    return this.retiredPromptDigests.size <= maxRetiredPrompts;
  }

  hasRetiredPrompt(normalizedPrompt: string): boolean {
    return (
      this.retiredPromptDigests.size > 0 && this.retiredPromptDigests.has(digest(normalizedPrompt))
    );
  }

  clear(): void {
    this.turnIds.clear();
    this.retiredPromptDigests.clear();
  }
}

function digest(text: string): string {
  return createHash("sha256").update(text, "utf16le").digest("hex");
}

/** Bound native turn IDs and retired Claude prompt evidence (PRD §5.4, C-API-70/C-API-71). */
import { createHash } from "node:crypto";

const maxNativeTurnIds = 1_024;
const maxNativeTurnIdCodeUnits = 128;
const maxRetiredPrompts = 64;

type ObservedTurn = "new" | "live" | "replay";
export const reusedTurnId: Readonly<Record<ObservedTurn, boolean>> = {
  new: false,
  live: true,
  replay: true,
};
type TurnIdRecordResult = ObservedTurn | "untrackable" | undefined;

/** Native IDs for a Claude guidance prompt that was screened again after an interrupt. */
export type ReplayedQueuedTurn = { readonly originTurnId: string; readonly replayTurnId: string };

export class PromptSubmissionHistory {
  private readonly turnIds = new Map<string, "live" | "replay">();
  private readonly retiredPromptDigests = new Set<string>();
  private activeTurnId: string | undefined;
  private readonly stoppingTurns = new Set<{ readonly turnId: string | undefined }>();

  get runningTurnId(): string | undefined {
    const active = this.activeTurnId;
    for (const stop of this.stoppingTurns) {
      if (stop.turnId === active) return undefined;
    }
    return active;
  }

  /** Claude can repeat the ending ID for new input while its Stop callback is still running. */
  readonly pauseGuidanceForStop = (turnId: string | undefined): (() => void) => {
    const stop = { turnId: turnId ?? this.activeTurnId };
    this.stoppingTurns.add(stop);
    return () => {
      this.stoppingTurns.delete(stop);
    };
  };

  endTurn(): void {
    this.activeTurnId = undefined;
  }

  /** Only the turn active at the physical Enter can match under a reused ID. */
  ownsGuidanceTurn(turnId: string, sentDuring: string | undefined): boolean {
    return turnId === sentDuring && turnId === this.activeTurnId;
  }

  /** Only the pending draft can supply the origin after an idle frame ended the turn. */
  moveQueuedTurn(
    { originTurnId, replayTurnId }: ReplayedQueuedTurn,
    draftTurnId: string | undefined,
  ): boolean {
    const origin = this.activeTurnId ?? draftTurnId;
    if (origin !== originTurnId || this.turnIds.get(replayTurnId) !== "replay") return false;
    this.activeTurnId = replayTurnId;
    return true;
  }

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
    if (prior === undefined) this.activeTurnId = turnId;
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
    this.endTurn();
    this.turnIds.clear();
    this.retiredPromptDigests.clear();
  }
}

function digest(text: string): string {
  return createHash("sha256").update(text, "utf16le").digest("hex");
}

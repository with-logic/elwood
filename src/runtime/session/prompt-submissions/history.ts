/** Bound native turn IDs and retired prompt evidence (PRD §5.4, C-API-70/C-API-71). */
import type { TextSubmissionKind } from "../../../core/control-queue/traits.ts";
import { digestPrompt } from "../../../core/input/prompt-digest.ts";

import { maxCorrelatedPromptCodeUnits } from "./draft.ts";

const maxNativeTurnIds = 1_024;
export const maxNativeTurnIdCodeUnits = 128;
const maxRetiredPrompts = 64;

type ObservedTurn = "new" | "live" | "replay";
export const reusedTurnId: Readonly<Record<ObservedTurn, boolean>> = {
  new: false,
  live: true,
  replay: true,
};
type TurnIdRecordResult = ObservedTurn | "untrackable" | undefined;

export class PromptSubmissionHistory {
  private readonly turnIds = new Map<string, "live" | "replay">();
  private readonly retiredPromptDigests = new Set<string>();
  private activeTurnId: string | undefined;

  get runningTurnId(): string | undefined {
    return this.activeTurnId;
  }

  endTurn(): void {
    this.activeTurnId = undefined;
  }

  /** Only the turn active at the physical Enter can match under a reused ID. */
  ownsGuidanceTurn(
    turnId: string,
    sentDuring: string | undefined,
    kind: TextSubmissionKind | undefined,
  ): boolean {
    return kind === "guidance" && turnId === sentDuring && turnId === this.activeTurnId;
  }

  /** Activates a native ID already observed without a visible submission. */
  activateRecordedTurn(turnId: string): boolean {
    if (this.turnIds.get(turnId) !== "replay") return false;
    this.activeTurnId = turnId;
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
    this.retiredPromptDigests.add(digestPrompt(normalizedPrompt));
    return this.retiredPromptDigests.size <= maxRetiredPrompts;
  }

  /** A late Codex echo can be safely ignored when the newer draft contains different text. */
  isExpiredEcho(native: string | undefined, displayed: string | undefined): boolean {
    return (
      displayed === undefined &&
      native !== undefined &&
      native.length <= maxCorrelatedPromptCodeUnits &&
      this.hasRetiredPrompt(native)
    );
  }

  hasRetiredPrompt(normalizedPrompt: string): boolean {
    return (
      this.retiredPromptDigests.size > 0 &&
      this.retiredPromptDigests.has(digestPrompt(normalizedPrompt))
    );
  }

  clear(): void {
    this.endTurn();
    this.turnIds.clear();
    this.retiredPromptDigests.clear();
  }
}

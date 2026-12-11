/** Correlate a successor's physical Enter with native turn evidence (PRD §7A.3, C-HOOK-15). */

import type { PreparedPaste } from "../../core/input/paste-guard.ts";
import {
  completesSuccessor,
  type EndSource,
  identifiesSubmission,
  physicalSubmission,
  type SubmissionOrderEntry,
} from "./physical-submission.ts";
import { RetiredCodexTurns } from "./retired-turns.ts";

export class CodexSubmissionOrder {
  private latest: SubmissionOrderEntry | undefined;
  private working = false;
  private nativeTurnIdReuseCount = 0;
  private nativeTurnId: string | undefined;
  private readonly retired = new RetiredCodexTurns();
  private lastVerifiedTurnId: string | undefined;

  get hasUntrackedPredecessor(): boolean {
    return this.retired.hasUnnamedEnd || this.latest?.hasUntrackedPredecessor === true;
  }

  get awaitsSuccessor(): boolean {
    return this.latest?.awaitsStart === true;
  }

  /** A matching native echo can supersede an open Stop even if forwarding later rejects. */
  get reusedTurnIdGeneration(): number {
    return this.nativeTurnIdReuseCount;
  }

  ownsStop(turnId: string): boolean {
    return this.nativeTurnId === turnId;
  }

  acceptsStop(turnId: string): boolean {
    if (this.retired.has(turnId)) return false;
    if (this.nativeTurnId !== undefined) return this.ownsStop(turnId);
    return !(
      this.awaitsSuccessor ||
      this.retired.hasUnnamedEnd ||
      (this.latest && this.retired.overflowed)
    );
  }

  deferPredecessorStop(turnId: string, finish: (turnId: string) => void): boolean {
    const entry = this.latest;
    if (!entry?.writing || entry.turnId || entry.priorTurnId !== turnId) return false;
    entry.writing.finishPredecessor = () => finish(turnId);
    return true;
  }

  /** Reserve the first Enter before the write can emit hooks. Guidance keeps its turn.
   * Roll back a rejected write while its reservation is still provisional. */
  async enter(
    normalizedPromptDigest: string,
    guidance: boolean,
    dispatch: () => void | Promise<void>,
    prepared?: PreparedPaste,
  ) {
    const previous = this.latest;
    if (guidance && (this.working || previous)) return dispatch();
    const entry = physicalSubmission(
      normalizedPromptDigest,
      previous,
      this.working,
      this.nativeTurnId,
      prepared?.enteredFromOwningStop === true,
    );
    const writing: NonNullable<SubmissionOrderEntry["writing"]> = {};
    entry.writing = writing;
    this.latest = entry;
    try {
      await dispatch();
    } catch (error) {
      if (this.latest === entry && !entry.turnId && entry.renderPhase !== "successor")
        this.latest = previous;
      throw error;
    } finally {
      entry.writing = undefined;
      if (!entry.turnId) writing.finishPredecessor?.();
    }
  }

  observeWorking(): void {
    if (this.latest?.renderPhase === "awaiting-work") this.latest.renderPhase = "successor";
    this.working = true;
  }

  observeVerifiedStart(turnId: string): boolean {
    const entry = this.latest;
    if (this.lastVerifiedTurnId === turnId || this.retired.has(turnId)) return false;
    this.lastVerifiedTurnId = turnId;
    if (this.retired.hasUnnamedEnd) {
      this.retired.nameUnnamedEnd(turnId);
      return false;
    }
    if (entry) {
      // After eviction an unpaired native ID can be an old turn's first rollout record.
      if (this.retired.overflowed && !entry.turnId) return false;
      // An identified rollout start settles the missing starts that precede that turn.
      if (entry.turnId === turnId) entry.unseenPredecessorStarts = 0;
      else if (entry.priorTurnId === turnId)
        entry.unseenPredecessorStarts = Math.min(
          entry.unseenPredecessorStarts,
          entry.unseenAfterPriorTurn,
        );
      else if (entry.unseenPredecessorStarts > 0) {
        entry.unseenPredecessorStarts--;
        this.working = true;
        return true;
      }
    }
    if (entry?.turnId && entry.overlaps && entry.turnId !== turnId) return true;
    if (entry && this.nativeTurnId !== turnId) {
      entry.awaitsStart = false;
      entry.turnId = turnId;
    }
    this.startNativeTurn(turnId);
    return true;
  }

  /** A matching submit echo can reclaim the native turn ID of the Stop that admitted its Enter. */
  claimReusedTurnId(turnId: string, readDigest: () => string): boolean {
    const entry = this.latest;
    if (
      !(entry?.canReuseNativeTurnId && entry.awaitsStart) ||
      entry.priorTurnId !== turnId ||
      entry.normalizedPromptDigest !== readDigest()
    )
      return false;
    this.nativeTurnIdReuseCount++;
    this.retired.reuse(turnId);
    entry.awaitsStart = false;
    entry.turnId = turnId;
    this.startNativeTurn(turnId);
    return true;
  }

  observeSubmit(turnId: string, getNormalizedPromptDigest: () => string): boolean {
    const entry = this.latest;
    if (this.retired.has(turnId) || this.retired.hasUnnamedEnd) return false;
    if (entry?.turnId && entry.overlaps && entry.turnId !== turnId) return false;
    if (entry && entry.turnId !== turnId && entry.priorTurnId !== turnId) {
      if (identifiesSubmission(entry, getNormalizedPromptDigest())) {
        entry.turnId = turnId;
        entry.awaitsStart = false;
        if (this.lastVerifiedTurnId === turnId) entry.unseenPredecessorStarts = 0;
      } else if (entry.overlaps || this.retired.overflowed) return false;
    }
    this.startNativeTurn(turnId);
    return true;
  }

  private startNativeTurn(turnId: string): void {
    if (this.nativeTurnId !== turnId) this.retired.remember(this.nativeTurnId);
    this.nativeTurnId = turnId;
    this.working = true;
  }

  /** An end can retire the preceding turn without spending the successor's physical Enter. */
  finishTurn(source: EndSource, turnId?: string): boolean {
    if (source === "hook" && turnId !== undefined && !this.acceptsStop(turnId)) return false;
    const entry = this.latest;
    if (entry?.overlaps) {
      // Generic completion has no turn ID to distinguish overlapping prompts.
      if (source === "hook" && turnId === undefined) return false;
      if (!completesSuccessor(entry, source)) {
        if (entry.renderPhase === "predecessor") entry.renderPhase = "awaiting-work";
        // B's hook can arrive before A's last repaint. B still owns its named Stop.
        this.retirePredecessor(entry, turnId);
        return false;
      }
    }
    if (source === "rendered" && !this.nativeTurnId) this.retired.rememberUnnamedEnd();
    this.latest = undefined;
    this.retireNativeTurn(turnId);
    return true;
  }

  private retirePredecessor(entry: SubmissionOrderEntry, turnId: string | undefined): void {
    if (entry.turnId) return;
    // A named Stop takes precedence over an idle repaint of the same turn.
    if (entry.writing) entry.writing.finishPredecessor ??= () => this.retireNativeTurn(turnId);
    else this.retireNativeTurn(turnId);
  }

  private retireNativeTurn(turnId: string | undefined): void {
    this.retired.remember(turnId ?? this.nativeTurnId);
    this.working = false;
    this.nativeTurnId = undefined;
  }
}

/** Track recovery revocation independently of confirmation receipts (C-API-31/73). */
import type { PreparedPaste, RecoveryCheck } from "../../core/input/paste-guard.ts";

export class CodexRecoveryEvidence {
  private verifiedStarts = 0;
  private distinctStarts = 0;
  private idleRecoveryRevocations = 0;
  private queuedTurn:
    | {
        id: string;
        digest: string;
        ended: boolean;
        tabRevoked: boolean;
        fastRevoked?: true;
        wake: () => void;
        wakeRetained?: () => void;
        unclassifiedStart?: string | undefined;
        workedAfterEnd?: true | undefined;
      }
    | undefined;

  private forgetQueue(): void {
    const wake = this.queuedTurn?.wakeRetained;
    this.queuedTurn = undefined;
    wake?.();
  }

  /** Revoke working Tab. A matching ID preserves the draft until its owning end is verified. */
  revokeUncheckedRecovery = (turnId?: string): void => {
    this.idleRecoveryRevocations++;
    const queued = this.queuedTurn;
    if (queued?.id !== turnId) this.forgetQueue();
    else if (queued) queued.tabRevoked = true;
  };

  noteQueuedDraftOwnerEnded = (turnId: string): void => {
    const turn = this.queuedTurn;
    if (turn?.id !== turnId) return;
    turn.ended = true;
    turn.wake();
    turn.wakeRetained?.();
  };

  awaitsQueuedOwnerEnd = (turnId: string): boolean =>
    this.queuedTurn?.id === turnId && !this.queuedTurn.ended;

  rejectQueuedRetry = (turnId: string, digest: () => string): void => {
    const turn = this.queuedTurn;
    if (!turn) return;
    if (turn.digest === digest()) this.forgetQueue();
    else if (turn.id === turnId) turn.fastRevoked = true;
  };

  observeRolloutBoundary = (phase: "start" | "end", turnId: string): void => {
    const turn = this.queuedTurn;
    if (phase === "end" || !turn || turn.id === turnId) {
      this.revokeUncheckedRecovery(turnId);
      return;
    }
    if (turn.unclassifiedStart && turn.unclassifiedStart !== turnId) {
      this.forgetQueue();
      return;
    }
    turn.fastRevoked = true;
    turn.unclassifiedStart = turnId;
  };

  observeSubmit = (turnId: string, queuedDigest: string | undefined): void => {
    const turn = this.queuedTurn;
    if (
      !turn ||
      queuedDigest === undefined ||
      turn.digest === queuedDigest ||
      (turn.unclassifiedStart && turn.unclassifiedStart !== turnId)
    ) {
      this.revokeUncheckedRecovery();
      return;
    }
    // The held composer admits no new automated paste. A different known
    // queue echo belongs to a prompt staged before this draft.
    turn.fastRevoked = true;
    if (turn.id === turnId) return;
    turn.id = turnId;
    turn.ended = false;
    turn.workedAfterEnd = undefined;
    turn.unclassifiedStart = undefined;
    turn.wakeRetained?.();
  };

  trackQueue(
    prepared: PreparedPaste,
    erase: () => void,
    activeTurn: () => string | undefined,
    digest: string,
  ) {
    const queue = prepared.queue;
    if (!queue) return;
    queue.onErased = erase;
    const turnId = activeTurn();
    if (turnId === undefined || !prepared.attemptQueuedRecovery) return;
    const pending = queue.watchNativePending();
    const completion = Promise.withResolvers<void>();
    const turn: NonNullable<CodexRecoveryEvidence["queuedTurn"]> = {
      id: turnId,
      digest,
      ended: false,
      tabRevoked: false,
      wake: completion.resolve,
    };
    this.queuedTurn = turn;
    prepared.queuedDraftOwnerEnded = completion.promise;
    const retireDraft = prepared.finishQueuedDraft;
    prepared.finishQueuedDraft = () => {
      pending.stop();
      if (this.queuedTurn === turn) this.queuedTurn = undefined;
      retireDraft?.();
    };
    const revoked = () =>
      turn.fastRevoked === true || this.queuedTurn !== turn || pending.revoked();
    const key = (): "\r" | "\t" | undefined => {
      const current = activeTurn();
      if (current === turnId)
        return !turn.tabRevoked && queue.submissionKey() === "\t" && !turn.tabRevoked
          ? "\t"
          : undefined;
      return turn.ended && current === undefined && !pending.sawPanel() && queue.matchesIdleDraft()
        ? "\r"
        : undefined;
    };
    queue.recovery = {
      revoked,
      key,
      retain: (wake) => {
        turn.wakeRetained = wake;
      },
      retainedRevoked: () => this.queuedTurn !== turn || pending.addedItems(),
      retainedKey: () =>
        turn.ended &&
        !turn.unclassifiedStart &&
        !turn.workedAfterEnd &&
        activeTurn() === undefined &&
        queue.matchesIdleDraft()
          ? "\r"
          : undefined,
    };
  }

  started(distinct: boolean): void {
    this.verifiedStarts++;
    this.distinctStarts += Number(distinct);
  }

  revokeIdleRecovery(): void {
    this.idleRecoveryRevocations++;
    const turn = this.queuedTurn;
    if (!turn?.ended) return;
    turn.fastRevoked = true;
    turn.workedAfterEnd = true;
  }

  capture(
    underlying: RecoveryCheck,
    needsDistinctStart: boolean,
    unchecked: boolean,
  ): RecoveryCheck {
    const generation = () => {
      if (unchecked) return this.verifiedStarts + this.idleRecoveryRevocations;
      return needsDistinctStart ? this.distinctStarts : this.verifiedStarts;
    };
    const atPaste = generation();
    return { revoked: () => generation() !== atPaste || underlying.revoked() };
  }
}

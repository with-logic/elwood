/** Track recovery revocation independently of confirmation receipts (C-API-31/73). */

import type { PasteSubmitMode } from "../../core/control-queue/traits.ts";
import type { PreparedPaste, RecoveryCheck } from "../../core/input/paste-guard.ts";
import type { CodexQueuedPrompts } from "./queued-prompts.ts";

export class CodexRecoveryEvidence {
  private verifiedStarts = 0;
  private distinctStarts = 0;
  private idleRecoveryRevocations = 0;
  private queuedDraftRecovery:
    | {
        ownerTurnId: string;
        draftDigest: string;
        ended: boolean;
        readonly previousOwners: Set<string>;
        tabRevoked: boolean;
        fastRevoked?: true;
        wake: () => void;
        wakeRetained?: () => void;
        unclassifiedStart?: string | undefined;
        workedAfterEnd?: true | undefined;
      }
    | undefined;

  private forgetQueue(): void {
    const wake = this.queuedDraftRecovery?.wakeRetained;
    this.queuedDraftRecovery = undefined;
    wake?.();
  }

  /** Revoke working Tab. A matching ID preserves the draft until its owning end is verified. */
  revokeUncheckedRecovery = (turnId?: string): void => {
    this.idleRecoveryRevocations++;
    const queued = this.queuedDraftRecovery;
    if (turnId && queued?.previousOwners.has(turnId)) return;
    if (queued?.ownerTurnId !== turnId) this.forgetQueue();
    else if (queued) queued.tabRevoked = true;
  };

  noteQueuedDraftOwnerEnded = (turnId: string): void => {
    const turn = this.queuedDraftRecovery;
    if (turn?.ownerTurnId !== turnId) return;
    turn.ended = true;
    turn.wake();
    turn.wakeRetained?.();
  };

  awaitsQueuedOwnerEnd = (turnId: string): boolean =>
    this.queuedDraftRecovery?.ownerTurnId === turnId && !this.queuedDraftRecovery.ended;

  rejectQueuedRetry = (turnId: string, digest: () => string): string | undefined => {
    const turn = this.queuedDraftRecovery;
    if (!turn) return;
    const submitted = digest();
    if (turn.draftDigest === submitted) this.forgetQueue();
    else if (turn.ownerTurnId === turnId) turn.fastRevoked = true;
    return submitted;
  };

  observeRolloutBoundary = (phase: "start" | "end", turnId: string): void => {
    const turn = this.queuedDraftRecovery;
    if (phase === "end" || !turn || turn.ownerTurnId === turnId) {
      this.revokeUncheckedRecovery(turnId);
      return;
    }
    if (turn.previousOwners.has(turnId)) return;
    if (turn.unclassifiedStart && turn.unclassifiedStart !== turnId) {
      this.forgetQueue();
      return;
    }
    turn.fastRevoked = true;
    turn.unclassifiedStart = turnId;
  };

  observeSubmit = (turnId: string, queuedDigest: string | undefined): void => {
    const turn = this.queuedDraftRecovery;
    if (
      !turn ||
      queuedDigest === undefined ||
      (turn.unclassifiedStart && turn.unclassifiedStart !== turnId)
    ) {
      this.revokeUncheckedRecovery();
      return;
    }
    // The held composer admits no new automated paste. A different known
    // queue echo belongs to a prompt staged before this draft.
    turn.fastRevoked = true;
    if (turn.ownerTurnId === turnId) return;
    turn.previousOwners.add(turn.ownerTurnId);
    turn.ownerTurnId = turnId;
    turn.ended = false;
    turn.workedAfterEnd = undefined;
    turn.unclassifiedStart = undefined;
    turn.wakeRetained?.();
  };
  async writeTab(
    session: object,
    queued: CodexQueuedPrompts,
    payload: string,
    prepared: PreparedPaste,
    activeTurn: () => string | undefined,
    dispatch: () => void | Promise<void>,
  ): Promise<void> {
    const { erase, digest } = queued.record(session, payload, prepared, activeTurn());
    this.trackQueue(prepared, erase, activeTurn, digest);
    try {
      await dispatch();
    } catch (error) {
      if (!prepared.queuedWriteStarted) erase();
      throw error;
    }
  }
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
    if (turnId === undefined || !(prepared.queuedRetry || prepared.retainedPrompt)) return;
    const pending = queue.watchNativePending();
    const completion = Promise.withResolvers<void>();
    const turn: NonNullable<CodexRecoveryEvidence["queuedDraftRecovery"]> = {
      ownerTurnId: turnId,
      draftDigest: digest,
      ended: false,
      previousOwners: new Set(),
      tabRevoked: false,
      wake: completion.resolve,
    };
    this.queuedDraftRecovery = turn;
    prepared.queuedDraftOwnerEnded = completion.promise;
    const retireDraft = prepared.finishDraftTracking;
    prepared.finishDraftTracking = () => {
      pending.stop();
      if (this.queuedDraftRecovery === turn) this.queuedDraftRecovery = undefined;
      retireDraft?.();
    };
    const revoked = () =>
      turn.fastRevoked === true || this.queuedDraftRecovery !== turn || pending.revoked();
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
      setRetainedWakeup: (wake) => {
        turn.wakeRetained = wake;
      },
      retainedRevoked: () => this.queuedDraftRecovery !== turn || pending.revokesRetainedRetry(),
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
    const turn = this.queuedDraftRecovery;
    if (!turn?.ended) return;
    turn.fastRevoked = true;
    turn.workedAfterEnd = true;
  }

  capture(
    underlying: RecoveryCheck,
    mode: PasteSubmitMode,
    turnActive: boolean,
    nativeTurnId: string | undefined,
  ): RecoveryCheck {
    const needsDistinctStart = turnActive && (mode === "guidance" || nativeTurnId === undefined);
    const generation = () => {
      if (mode === "unchecked_prompt") return this.verifiedStarts + this.idleRecoveryRevocations;
      return needsDistinctStart ? this.distinctStarts : this.verifiedStarts;
    };
    const atPaste = generation();
    return { revoked: () => generation() !== atPaste || underlying.revoked() };
  }
}

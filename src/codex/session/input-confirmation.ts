/** Observe fresh turn evidence after a physical Codex prompt submission (PRD §5.3, §5.7). */
import type { PasteSubmitMode } from "../../core/control-queue/traits.ts";
import type {
  PasteConfirmation,
  PasteDispatch,
  PreparedPaste,
  RecoveryCheck,
} from "../../core/input/paste-guard.ts";
import type { SubmissionIdentity } from "../../runtime/session/submission-ledger.ts";
import { codexSubmittedDigest } from "../accepted-turn.ts";
import {
  type InputConfirmationSession,
  matchPhysicalEnter,
  observeFirstPromptKey,
  prepareEnter,
  watchEnter,
} from "./physical-enter.ts";
import { CodexQueuedPrompts } from "./queued-prompts.ts";
import { CodexRecoveryEvidence } from "./recovery-evidence.ts";
import { watchRetainedRollout } from "./retained-rollout.ts";
import { confirmSharedEnter, type Submission } from "./shared-turn-echoes.ts";
import { UnmatchedSubmitStarts } from "./unmatched-submit-starts.ts";

type SubmitEcho = { turnId: string; prompt: string; submittedDigest?: string | undefined };
export class CodexInputConfirmation implements PasteConfirmation {
  private readonly session: InputConfirmationSession;
  private readonly pending = new Set<Submission>();
  private readonly queued = new CodexQueuedPrompts();
  private readonly unmatchedStarts = new UnmatchedSubmitStarts();
  private workingEnter: Submission | undefined;
  private turnActive = false;
  private nativeTurnId: string | undefined;
  private lastEndedTurnId: string | undefined;
  private lastSubmittedTurnId: string | undefined;
  private readonly recovery = new CodexRecoveryEvidence();
  readonly retainedRollout: ReturnType<typeof watchRetainedRollout>;
  constructor(session: InputConfirmationSession) {
    this.session = session;
    this.retainedRollout = watchRetainedRollout(
      session,
      this.pending,
      this.queued,
      this.takeQueued,
      () => this.nativeTurnId,
    );
    session.closing.signal.addEventListener(
      "abort",
      () => {
        for (const entry of this.pending) this.remove(entry);
        this.retireWorkingEnter();
      },
      { once: true },
    );
  }
  revokeUncheckedRecovery = this.recovery.revokeUncheckedRecovery;
  noteQueuedDraftOwnerEnded = this.recovery.noteQueuedDraftOwnerEnded;
  awaitsQueuedOwnerEnd = this.recovery.awaitsQueuedOwnerEnd;
  rejectQueuedRetry = (turnId: string, prompt: string) =>
    this.recovery.rejectQueuedRetry(turnId, () => codexSubmittedDigest(this.session, prompt));
  observeRolloutBoundary = this.recovery.observeRolloutBoundary;
  observeRecoverySubmit = this.recovery.observeSubmit;
  observeWorking(): void {
    this.recovery.revokeIdleRecovery();
    const entry = this.pending.size === 1 ? this.pending.values().next().value : undefined;
    if (entry && !entry.retainedPrompt && !this.queued.hasUnmatched && !this.turnActive) {
      this.workingEnter = entry;
      this.pending.delete(entry);
    }
    this.turnActive = true;
  }
  identifyEnterFromStart(turnId: string): SubmissionIdentity | undefined {
    if (this.unmatchedStarts.blocksEnterOwner(turnId)) return undefined;
    if (!this.queued.hasUnmatched && this.workingEnter && this.nativeTurnId === undefined)
      return this.workingEnter.owner();
    if (this.queued.hasUnmatched || this.pending.size !== 1) return undefined;
    const entry = this.pending.values().next().value;
    if (!entry?.retainedPrompt && this.turnActive && this.nativeTurnId === undefined)
      return undefined;
    return entry?.priorTurnId === turnId ? undefined : entry?.owner();
  }
  observeVerifiedRootStart(rootTurnId: string, admitted = false): void {
    if (admitted) this.retireWorkingEnter();
    if (this.unmatchedStarts.excludesStart(rootTurnId)) return;
    if (rootTurnId === this.lastEndedTurnId || rootTurnId === this.nativeTurnId) return;
    const distinct = !this.turnActive || this.nativeTurnId !== undefined;
    this.recovery.started(distinct);
    if (distinct) this.confirmUnambiguous();
    this.turnActive = true;
    this.nativeTurnId = rootTurnId;
  }
  takeQueued = (echo: SubmitEcho, expired = false): string | undefined => {
    const { turnId, prompt } = echo;
    const prior = this.unmatchedStarts.queuedDigest(turnId, prompt);
    if (prior === undefined && !this.queued.hasUnmatched) return undefined;
    echo.submittedDigest ??= codexSubmittedDigest(this.session, prompt);
    if (prior === echo.submittedDigest) return prior;
    if (!this.queued.take(echo.submittedDigest, prompt, turnId, expired)) return undefined;
    this.unmatchedStarts.rememberQueued(turnId, prompt, echo.submittedDigest);
    return echo.submittedDigest;
  };
  observeSubmit(echo: SubmitEcho, shared: boolean | "retained" = false, queued = false) {
    const { turnId, prompt, submittedDigest } = echo;
    if (turnId === this.lastEndedTurnId) return;
    const digest = () => submittedDigest ?? codexSubmittedDigest(this.session, prompt);
    if (turnId === this.lastSubmittedTurnId) {
      if (!queued && shared && turnId === this.nativeTurnId)
        confirmSharedEnter(this.session, this.pending, turnId, digest(), shared === "retained");
      return;
    }
    const match = queued
      ? undefined
      : matchPhysicalEnter(this.pending, this.workingEnter, turnId, this.nativeTurnId, digest);
    if (match) this.remove(match);
    else this.unmatchedStarts.remember(turnId);
    this.retireWorkingEnter();
    this.turnActive = true;
    this.lastSubmittedTurnId = this.nativeTurnId = turnId;
    match?.retainedPrompt?.confirm(turnId);
    const owner = match?.owner();
    if (owner && this.session.submissionLedger!.owns(owner)) match!.acceptance?.confirmNative();
    return owner;
  }
  turnEnded(nativeEnd = true): void {
    if (nativeEnd) this.revokeUncheckedRecovery(this.nativeTurnId ?? this.lastEndedTurnId);
    this.retireWorkingEnter();
    if (!this.turnActive) this.confirmUnambiguous(true);
    this.lastEndedTurnId = this.nativeTurnId ?? this.lastEndedTurnId;
    this.turnActive = false;
    this.nativeTurnId = undefined;
  }
  private confirmUnambiguous(unpairedEnd = false): void {
    if (this.queued.hasUnmatched || this.pending.size > 1) return;
    const entry = this.pending.values().next().value;
    if (entry && !entry.retainedPrompt && !(unpairedEnd && entry.requiresNewStart))
      this.remove(entry);
  }
  private retireWorkingEnter(): void {
    if (this.workingEnter) this.remove(this.workingEnter);
  }
  private remove(entry: Submission): boolean {
    clearTimeout(entry.timer);
    if (this.workingEnter === entry) this.workingEnter = undefined;
    return this.pending.delete(entry);
  }
  captureRecovery(recoveryCheck: RecoveryCheck, mode: PasteSubmitMode): RecoveryCheck {
    return this.recovery.capture(recoveryCheck, mode, this.turnActive, this.nativeTurnId);
  }
  observePaste(
    forward: PasteDispatch,
    payload: string,
    guidance: boolean,
    prepared?: PreparedPaste,
  ): PasteDispatch {
    return observeFirstPromptKey(
      forward,
      prepared,
      (dispatch) => this.observeEnter(dispatch, guidance, payload, prepared),
      (dispatch) =>
        this.recovery.writeTab(
          this.session,
          this.queued,
          payload,
          prepared!,
          () => this.nativeTurnId,
          dispatch,
        ),
    );
  }
  private async observeEnter(
    dispatch: () => void | Promise<void>,
    guidance: boolean,
    payload: string,
    prepared?: PreparedPaste,
  ): Promise<void> {
    if ((guidance && this.turnActive) || this.session.closing.signal.aborted) return dispatch();
    const capture = prepareEnter(
      this.session,
      prepared,
      payload,
      this.turnActive,
      this.nativeTurnId,
    );
    const { entry } = capture;
    this.retireWorkingEnter();
    this.pending.add(entry);
    if (entry.acceptance) entry.acceptance.onConfirmed = () => this.remove(entry);
    try {
      await capture.write(dispatch, () =>
        this.queued.noteEnter(entry.normalizedPromptDigest, payload),
      );
    } catch (error) {
      this.remove(entry);
      throw error;
    }
    if (!this.pending.has(entry) && this.workingEnter !== entry) return;
    watchEnter(this.session, entry, () => this.remove(entry), prepared);
  }
}

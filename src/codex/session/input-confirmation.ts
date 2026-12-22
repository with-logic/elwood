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
import { type InputConfirmationSession, prepareEnter, watchEnter } from "./physical-enter.ts";
import { CodexQueuedPrompts } from "./queued-prompts.ts";
import { CodexRecoveryEvidence } from "./recovery-evidence.ts";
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
  constructor(session: InputConfirmationSession) {
    this.session = session;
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
  rejectQueuedRetry = this.recovery.rejectQueuedRetry;
  observeRolloutStart = this.recovery.observeRolloutStart;
  observeRecoverySubmit(echo: SubmitEcho, queued: boolean): void {
    this.recovery.observeSubmit(echo.turnId, queued ? echo.submittedDigest : undefined);
  }
  observeWorking(): void {
    // Paint in the same working turn revokes idle Enter recovery only.
    this.recovery.revokeIdleRecovery();
    if (!(this.queued.hasUnmatched || this.turnActive) && this.pending.size === 1) {
      this.workingEnter = this.pending.values().next().value!;
      this.pending.delete(this.workingEnter);
    }
    this.turnActive = true;
  }
  identifyEnterFromStart(turnId: string): SubmissionIdentity | undefined {
    if (this.unmatchedStarts.blocksEnterOwner(turnId)) return undefined;
    if (!this.queued.hasUnmatched && this.workingEnter && this.nativeTurnId === undefined)
      return this.workingEnter.owner();
    if (
      this.queued.hasUnmatched ||
      this.pending.size !== 1 ||
      (this.turnActive && this.nativeTurnId === undefined)
    )
      return undefined;
    const entry = this.pending.values().next().value;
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
  takeQueued(echo: SubmitEcho): boolean {
    const { turnId, prompt } = echo;
    const prior = this.unmatchedStarts.queuedDigest(turnId, prompt);
    if (prior === undefined && !this.queued.hasUnmatched) return false;
    echo.submittedDigest ??= codexSubmittedDigest(this.session, prompt);
    if (prior === echo.submittedDigest) return true;
    const queued = this.queued.take(echo.submittedDigest, prompt);
    if (queued) this.unmatchedStarts.rememberQueued(turnId, prompt, echo.submittedDigest);
    return queued;
  }
  observeSubmit({ turnId, prompt, submittedDigest }: SubmitEcho, shared = false, queued = false) {
    if (turnId === this.lastEndedTurnId) return;
    const digest = () => submittedDigest ?? codexSubmittedDigest(this.session, prompt);
    if (turnId === this.lastSubmittedTurnId) {
      if (!queued && shared && turnId === this.nativeTurnId)
        confirmSharedEnter(this.session, this.pending, turnId, digest());
      return;
    }
    const match = queued ? undefined : this.matchEnter(turnId, digest);
    if (match) this.remove(match);
    else this.unmatchedStarts.remember(turnId);
    this.retireWorkingEnter();
    this.turnActive = true;
    this.lastSubmittedTurnId = this.nativeTurnId = turnId;
    const owner = match?.owner();
    if (owner && this.session.submissionLedger!.owns(owner)) match!.acceptance?.confirmNative();
    return owner;
  }
  private matchEnter(turnId: string, digest: () => string): Submission | undefined {
    if (!(this.pending.size || this.workingEnter)) return undefined;
    const submitted = digest();
    const matches = (entry: Submission) =>
      entry.priorTurnId !== turnId && entry.normalizedPromptDigest === submitted;
    const working = this.workingEnter;
    return (
      this.pending.values().find(matches) ??
      (working && this.nativeTurnId === undefined && matches(working) ? working : undefined)
    );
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
    if (entry && !(unpairedEnd && entry.requiresNewStart)) this.remove(entry);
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
    const needsDistinctStart =
      this.turnActive && (mode === "guidance" || this.nativeTurnId === undefined);
    return this.recovery.capture(recoveryCheck, needsDistinctStart, mode === "unchecked_prompt");
  }
  observePaste(
    forward: PasteDispatch,
    payload: string,
    guidance: boolean,
    prepared?: PreparedPaste,
  ): PasteDispatch {
    let entered = false;
    return (data, dispatch) => {
      if (entered || (data !== "\r" && !(data === "\t" && prepared?.queuedDraft)))
        return forward(data, dispatch);
      entered = true;
      if (data === "\r")
        return forward(data, () => this.observeEnter(dispatch, guidance, payload, prepared));
      return forward(data, async () => {
        const erase = this.queued.record(this.session, payload, prepared!);
        this.recovery.trackQueue(
          prepared!,
          erase,
          () => this.nativeTurnId,
          codexSubmittedDigest(this.session, payload),
        );
        try {
          await dispatch();
        } catch (error) {
          if (!prepared?.queuedWriteStarted) erase();
          throw error;
        }
      });
    };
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
    watchEnter(this.session, entry, () => this.remove(entry));
  }
}

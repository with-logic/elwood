/** Observe fresh turn evidence after a physical Codex prompt submission (PRD §5.3, §5.7). */

import type {
  PasteConfirmation,
  PasteDispatch,
  PreparedPaste,
  RecoveryCheck,
} from "../../core/input/paste-guard.ts";
import { acceptanceSignalForSession } from "../../core/simple/acceptance-signal.ts";
import { outsideStopInput } from "../../core/stop-input.ts";
import type { SessionWarningSink } from "../../core/warnings/session.ts";
import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../runtime/session/submission-ledger.ts";
import { codexSubmittedDigest } from "../accepted-turn.ts";
import { codexPromptConfirmationMs as confirmationMs } from "./prompt-receipt.ts";
import { confirmSharedEnter, type Submission } from "./shared-turn-echoes.ts";
import { UnmatchedSubmitStarts } from "./unmatched-submit-starts.ts";
import { emitPromptStartUnconfirmed } from "./warnings.ts";

type Session = SessionWarningSink & {
  readonly elwoodSessionId: string;
  readonly submissionLedger?: SubmissionLedger;
  readonly closing: { readonly signal: AbortSignal };
};

type SubmitEcho = { turnId: string; prompt: string; submittedDigest?: string | undefined };
export class CodexInputConfirmation implements PasteConfirmation {
  private readonly session: Session;
  private readonly pending = new Set<Submission>();
  private readonly unmatchedStarts = new UnmatchedSubmitStarts();
  private workingEnter: Submission | undefined;
  private turnActive = false;
  private nativeTurnId: string | undefined;
  private lastEndedTurnId: string | undefined;
  private lastSubmittedTurnId: string | undefined;
  private verifiedStarts = 0;
  private distinctStarts = 0;
  constructor(session: Session) {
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

  observeWorking(): void {
    // Work from an already active turn cannot corroborate its successor.
    if (!this.turnActive && this.pending.size === 1) {
      this.workingEnter = this.pending.values().next().value!;
      this.pending.delete(this.workingEnter);
    }
    this.turnActive = true;
  }

  identifyEnterFromStart(turnId: string): SubmissionIdentity | undefined {
    if (this.workingEnter && this.nativeTurnId === undefined) return this.workingEnter.owner();
    if (this.pending.size !== 1 || (this.turnActive && this.nativeTurnId === undefined))
      return undefined;
    const entry = this.pending.values().next().value;
    return entry?.priorTurnId === turnId ? undefined : entry?.owner();
  }

  observeVerifiedRootStart(rootTurnId: string, admitted = false): void {
    if (admitted) this.retireWorkingEnter();
    if (this.unmatchedStarts.excludesStart(rootTurnId)) return;
    if (rootTurnId === this.lastEndedTurnId || rootTurnId === this.nativeTurnId) return;
    this.verifiedStarts++;
    if (!this.turnActive || this.nativeTurnId !== undefined) {
      this.distinctStarts++;
      this.confirmUnambiguous();
    }
    // After a screen-only start, this ID could still belong to the rendered turn.
    // Its submit echo can identify which physical Enter Codex accepted.
    this.turnActive = true;
    this.nativeTurnId = rootTurnId;
  }

  /** Return the matching physical submission owner, if the echo identifies one. */
  observeSubmit({ turnId, prompt, submittedDigest }: SubmitEcho, shared = false) {
    if (turnId === this.lastEndedTurnId) return;
    if (turnId === this.lastSubmittedTurnId) {
      if (shared && turnId === this.nativeTurnId) {
        const digest = submittedDigest ?? codexSubmittedDigest(this.session, prompt);
        confirmSharedEnter(this.session, this.pending, turnId, digest);
      }
      return;
    }
    let match: Submission | undefined;
    if (this.pending.size || this.workingEnter) {
      const digest = submittedDigest ?? codexSubmittedDigest(this.session, prompt);
      const matches = (entry: Submission) =>
        entry.priorTurnId !== turnId && entry.normalizedPromptDigest === digest;
      match = this.pending.values().find(matches);
      const working = this.workingEnter;
      if (!match && working && matches(working) && this.nativeTurnId === undefined) match = working;
    }
    if (match) this.remove(match);
    else this.unmatchedStarts.remember(turnId);
    this.retireWorkingEnter();
    this.turnActive = true;
    this.lastSubmittedTurnId = this.nativeTurnId = turnId;
    const owner = match?.owner();
    if (owner && this.session.submissionLedger!.owns(owner)) match!.acceptance?.confirmNative();
    return owner;
  }

  turnEnded(): void {
    this.retireWorkingEnter();
    // Only an end without a known turn can confirm a preceding Enter.
    if (!this.turnActive) this.confirmUnambiguous(true);
    this.lastEndedTurnId = this.nativeTurnId ?? this.lastEndedTurnId;
    this.turnActive = false;
    this.nativeTurnId = undefined;
  }

  private confirmUnambiguous(unpairedEnd = false): void {
    // Only the native echo distinguishes overlapping physical submissions.
    if (this.pending.size > 1) return;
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

  captureRecovery(recoveryCheck: RecoveryCheck, guidance: boolean): RecoveryCheck {
    // A delayed predecessor start cannot revoke recovery during a screen-only turn.
    const needsDistinctStart = this.turnActive && (guidance || this.nativeTurnId === undefined);
    const generation = needsDistinctStart ? () => this.distinctStarts : () => this.verifiedStarts;
    const atPaste = generation();
    return { revoked: () => generation() !== atPaste || recoveryCheck.revoked() };
  }
  observePaste(
    forward: PasteDispatch,
    payload: string,
    guidance: boolean,
    prepared?: PreparedPaste,
  ): PasteDispatch {
    let entered = false;
    return (data, dispatch) => {
      if (data !== "\r" || entered) return forward(data, dispatch);
      entered = true;
      return forward(data, () => this.observeEnter(dispatch, guidance, payload, prepared));
    };
  }

  private async observeEnter(
    dispatch: () => void | Promise<void>,
    guidance: boolean,
    payload: string,
    prepared?: PreparedPaste,
  ): Promise<void> {
    if ((guidance && this.turnActive) || this.session.closing.signal.aborted) return dispatch();
    let forwarding = true;
    let identity: SubmissionIdentity | undefined;
    const entry: Submission = {
      acceptance: prepared?.acceptance,
      owner: () =>
        identity ?? (forwarding ? this.session.submissionLedger?.pendingEnter : undefined),
      requiresNewStart: this.turnActive,
      priorTurnId: this.nativeTurnId,
      normalizedPromptDigest:
        prepared?.normalizedPromptDigest ??
        acceptanceSignalForSession(this.session).pastedDigest(payload),
    };
    this.retireWorkingEnter();
    this.pending.add(entry);
    if (entry.acceptance) entry.acceptance.onConfirmed = () => this.remove(entry);
    try {
      const write = dispatch();
      identity = this.session.submissionLedger?.pendingEnter;
      forwarding = false;
      await write;
    } catch (error) {
      this.remove(entry);
      throw error;
    }
    if (!this.pending.has(entry) && this.workingEnter !== entry) return;
    entry.timer = outsideStopInput(() =>
      setTimeout(() => {
        if (this.remove(entry)) emitPromptStartUnconfirmed(this.session, confirmationMs);
      }, confirmationMs),
    );
    entry.timer.unref();
  }
}

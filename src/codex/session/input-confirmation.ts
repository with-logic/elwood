/** Observe fresh turn evidence after a physical Codex prompt submission (PRD §5.3, §5.7). */
import type {
  PasteConfirmation,
  PasteDispatch,
  PreparedPaste,
  RecoveryCheck,
} from "../../core/input/paste-guard.ts";
import { acceptanceSignalForSession } from "../../core/simple/acceptance-signal.ts";
import type { SessionWarningSink } from "../../core/warnings/session.ts";
import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../runtime/session/submission-ledger.ts";
import { armPromptDeadline } from "./prompt-deadline.ts";
import { CodexRolloutStarts, type StartOwner, type StartSlot } from "./rollout-starts.ts";

type Session = SessionWarningSink & {
  readonly elwoodSessionId: string;
  readonly submissionLedger?: SubmissionLedger;
  readonly closing: { readonly signal: AbortSignal };
  readonly terminal?: { readonly xterm: object };
};

type Submission = StartSlot & {
  readonly requiresNewStart: boolean;
  timer?: NodeJS.Timeout;
};

export class CodexInputConfirmation implements PasteConfirmation {
  private readonly session: Session;
  private readonly pending = new Set<Submission>();
  private readonly starts = new CodexRolloutStarts();
  private workingEnter: Submission | undefined;
  private turnActive = false;
  private nativeTurnId: string | undefined;
  private lastEndedTurnId: string | undefined;
  private lastSubmittedTurnId: string | undefined;
  constructor(session: Session) {
    this.session = session;
    if (session.terminal) this.starts.watchCallerInput(session.terminal, session.closing.signal);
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
    // Rendered-only work still occupies a slot in the ordering of future rollout starts.
    if (!(this.turnActive || this.workingEnter || this.pending.size > 0))
      this.starts.stage({ owner: () => undefined });
    this.turnActive = true;
  }

  observeVerifiedRootStart(turnId: string): StartOwner {
    const fresh = this.starts.isFirstVerifiedStart(turnId) && turnId !== this.lastEndedTurnId;
    const slot = this.starts.match(turnId, fresh && turnId !== this.nativeTurnId);
    if (slot === "ambiguous") return slot;
    const owner = slot?.owner();
    slot?.confirm?.();
    // Keep the old identity for alias retirement without changing the current monitor state.
    if (owner && !this.session.submissionLedger?.owns(owner)) return owner;
    if (!fresh || turnId === this.nativeTurnId) return owner;
    this.starts.noteStart(!!owner || !this.turnActive || this.nativeTurnId !== undefined);
    this.turnActive = true;
    this.nativeTurnId = turnId;
    return slot ? (owner ?? "ambiguous") : undefined;
  }

  /** Return the matching physical submission owner, if the echo identifies one. */
  observeSubmit(turnId: string, prompt: string): StartOwner {
    const known = this.starts.physicalOwnerOf(turnId);
    if (known !== undefined) return known;
    if (turnId === this.lastEndedTurnId || turnId === this.lastSubmittedTurnId) return;
    const match =
      this.pending.size || this.workingEnter || this.starts.hasUnaliasedEndedEnter
        ? this.starts.matchEcho(
            turnId,
            acceptanceSignalForSession(this.session).submittedDigest({
              hook_event_name: "UserPromptSubmit",
              prompt,
            }),
            this.pending,
            this.nativeTurnId === undefined ? this.workingEnter : undefined,
            this.session.submissionLedger,
          )
        : undefined;
    if (match === "ambiguous") return match;
    const owner = match?.owner();
    if (match) {
      match.turnId = turnId;
      match.confirm?.();
      if (owner && !this.session.submissionLedger?.owns(owner)) return owner;
    } else this.starts.rememberUnmatched(turnId);
    this.retireWorkingEnter();
    this.turnActive = true;
    this.lastSubmittedTurnId = this.nativeTurnId = turnId;
    return owner;
  }

  turnEnded(): void {
    this.retireWorkingEnter();
    // An end with no observed start can confirm one preceding Enter. An end
    // for a known turn never confirms a physical Enter that targets its successor.
    if (!this.turnActive && this.pending.size === 1) {
      const entry = this.pending.values().next().value!;
      if (!entry.requiresNewStart && this.starts.markUnpairedEnd(entry)) this.remove(entry);
    }
    this.lastEndedTurnId = this.nativeTurnId ?? this.lastEndedTurnId;
    this.turnActive = false;
    this.nativeTurnId = undefined;
  }

  private retireWorkingEnter(): void {
    if (this.workingEnter) this.remove(this.workingEnter);
  }

  private remove(entry: Submission): boolean {
    clearTimeout(entry.timer);
    if (this.workingEnter === entry) this.workingEnter = undefined;
    return this.pending.delete(entry);
  }

  captureRecovery(
    recoveryCheck: RecoveryCheck,
    guidance: boolean,
    prepared?: PreparedPaste,
  ): RecoveryCheck {
    const needsDistinctStart = this.turnActive && (guidance || this.nativeTurnId === undefined);
    return this.starts.captureRecovery(
      recoveryCheck,
      needsDistinctStart,
      this.session.submissionLedger,
      guidance ? undefined : prepared,
    );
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
      owner: () =>
        identity ?? (forwarding ? this.session.submissionLedger?.pendingEnter : undefined),
      confirm: () => {
        this.starts.confirmPaste(prepared);
        this.remove(entry);
      },
      requiresNewStart: this.turnActive,
      priorTurnId: this.nativeTurnId,
      normalizedPromptDigest:
        prepared?.normalizedPromptDigest ??
        acceptanceSignalForSession(this.session).pastedDigest(payload),
    };
    this.retireWorkingEnter();
    this.starts.bindPaste(prepared, entry.owner);
    this.starts.stage(entry);
    this.pending.add(entry);
    try {
      const write = dispatch();
      identity = this.session.submissionLedger?.pendingEnter;
      forwarding = false;
      await write;
    } catch (error) {
      this.starts.withdraw(entry);
      this.remove(entry);
      throw error;
    }
    // The physical write can synchronously deliver the confirmation or close the session.
    if (!this.pending.has(entry) && this.workingEnter !== entry) return;
    entry.timer = armPromptDeadline(this.session, entry.owner, () => this.remove(entry));
  }
}

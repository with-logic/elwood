/** Observe fresh turn evidence after a physical Codex prompt submission (PRD §5.3, §5.7). */
import type {
  PasteConfirmation,
  PasteDispatch,
  PreparedPaste,
  RecoveryCheck,
} from "../../core/input/paste-guard.ts";
import { acceptanceSignalForSession } from "../../core/simple/acceptance-signal.ts";
import type { SessionWarningSink } from "../../core/warnings/session.ts";
import { armPromptDeadline } from "./prompt-deadline.ts";
import { RolloutStartAttribution, type RolloutStartSlot } from "./rollout-start-attribution.ts";
import { UnmatchedSubmitStarts } from "./unmatched-submit-starts.ts";

// Codex usually writes starts quickly. The warning allows five seconds for acceptance evidence.
const confirmationMs = 5_000;

type Session = SessionWarningSink & {
  readonly elwoodSessionId: string;
  readonly closing: { readonly signal: AbortSignal };
};

type Submission = RolloutStartSlot & {
  readonly requiresNewStart: boolean;
  readonly priorTurnId: string | undefined;
  readonly normalizedPromptDigest: string;
  timer?: NodeJS.Timeout;
};

export class CodexInputConfirmation implements PasteConfirmation {
  private readonly session: Session;
  private readonly pending = new Set<Submission>();
  private readonly unmatchedStarts = new UnmatchedSubmitStarts();
  private readonly rolloutStarts = new RolloutStartAttribution();
  private current: RolloutStartSlot | undefined;
  private turnActive = false;
  private nativeTurnId: string | undefined;
  private lastEndedTurnId: string | undefined;
  private lastSubmittedTurnId: string | undefined;
  constructor(session: Session) {
    this.session = session;
    session.closing.signal.addEventListener(
      "abort",
      () => {
        for (const entry of this.pending) this.remove(entry);
      },
      { once: true },
    );
  }

  /** Fresh working evidence confirms a single pending Enter when no turn is active. */
  observeWorking(): void {
    if (!this.turnActive) {
      if (!this.current) {
        this.current = {};
        this.rolloutStarts.add(this.current);
      }
      this.confirmUnambiguous();
    }
    this.turnActive = true;
  }

  /** Called only for a fresh, verified start admitted by the adapter's native turn observer. */
  observeVerifiedRootStart(rootTurnId: string): void {
    const fresh =
      !this.unmatchedStarts.excludesStart(rootTurnId) &&
      rootTurnId !== this.lastEndedTurnId &&
      rootTurnId !== this.nativeTurnId;
    const slot = this.rolloutStarts.observe(rootTurnId, fresh);
    if (!fresh || slot === "ambiguous") return;
    const confirmsOldestPending = slot !== undefined && slot === this.pending.values().next().value;
    slot?.confirmStart?.();
    if (slot && slot !== this.current) return;
    const distinct = confirmsOldestPending || !this.turnActive || this.nativeTurnId !== undefined;
    this.rolloutStarts.noteStart(distinct, !slot);
    this.turnActive = true;
    this.nativeTurnId = rootTurnId;
  }

  /** A fresh submit echo confirms the oldest matching Enter whose prior turn differs from this one. */
  observeSubmit(turnId: string, prompt: string): void {
    if (
      turnId === this.lastEndedTurnId ||
      turnId === this.lastSubmittedTurnId ||
      turnId === this.rolloutStarts.lastVerifiedEnterTurnId
    )
      return;
    let match: Submission | undefined;
    if (this.pending.size) {
      const digest = acceptanceSignalForSession(this.session).submittedDigest({
        hook_event_name: "UserPromptSubmit",
        prompt,
      });
      const matches = (entry: Submission) =>
        entry.priorTurnId !== turnId && entry.normalizedPromptDigest === digest;
      match = this.pending.values().find(matches);
    }
    if (match) {
      match.turnId = turnId;
      this.remove(match);
    } else this.unmatchedStarts.remember(turnId);
    this.turnActive = true;
    this.lastSubmittedTurnId = this.nativeTurnId = turnId;
  }

  turnEnded(): void {
    // An end with no observed start can confirm one preceding Enter. An end
    // for a known turn never confirms a physical Enter that targets its successor.
    if (!this.turnActive) this.confirmUnambiguous(true);
    this.lastEndedTurnId = this.nativeTurnId ?? this.lastEndedTurnId;
    this.turnActive = false;
    this.nativeTurnId = undefined;
    if (!this.isPending(this.current)) this.current = undefined;
  }

  private isPending(slot: RolloutStartSlot | undefined): boolean {
    return this.pending.values().some((entry) => entry === slot);
  }

  private confirmUnambiguous(unpairedEnd = false): void {
    if (this.pending.size > 1) return;
    const entry = this.pending.values().next().value;
    if (entry && !(unpairedEnd && entry.requiresNewStart)) this.remove(entry);
  }

  private remove(entry: Submission): void {
    clearTimeout(entry.timer);
    this.pending.delete(entry);
  }

  captureRecovery(
    recoveryCheck: RecoveryCheck,
    guidance: boolean,
    prepared?: PreparedPaste,
  ): RecoveryCheck {
    const distinct = this.turnActive && (guidance || this.nativeTurnId === undefined);
    return this.rolloutStarts.captureRecovery(
      recoveryCheck,
      distinct,
      guidance ? undefined : prepared,
    );
  }
  /** Each prompt's first physical Enter owns one deadline, including inside a prior turn's Stop. */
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
    const entry: Submission = {
      requiresNewStart: this.turnActive,
      priorTurnId: this.nativeTurnId,
      normalizedPromptDigest:
        prepared?.normalizedPromptDigest ??
        acceptanceSignalForSession(this.session).pastedDigest(payload),
    };
    const pasteStart = this.rolloutStarts.pasteStart(prepared);
    entry.confirmStart = () => {
      if (pasteStart) pasteStart.confirmed = true;
      this.remove(entry);
    };
    const previous = this.current;
    this.current = entry;
    this.rolloutStarts.add(entry);
    this.pending.add(entry);
    try {
      await dispatch();
    } catch (error) {
      const withdrawn = this.rolloutStarts.withdraw(entry);
      if (withdrawn && this.current === entry)
        this.current = this.turnActive || this.isPending(previous) ? previous : undefined;
      this.remove(entry);
      throw error;
    }
    // The physical write can synchronously deliver the confirmation or close the session.
    if (!this.pending.has(entry)) return;
    entry.timer = armPromptDeadline(this.session, confirmationMs, () => this.remove(entry));
  }
}

/** Observe fresh turn evidence after a physical Codex prompt submission (PRD §5.3, §5.7). */
import { runContained } from "../../core/contained.ts";
import type {
  PasteConfirmation,
  PasteDispatch,
  PasteEnterOwner,
  PreparedPaste,
  RecoveryCheck,
} from "../../core/input/paste-guard.ts";
import { acceptanceSignalForSession } from "../../core/simple/acceptance-signal.ts";
import { outsideStopInput } from "../../core/stop-input.ts";
import type { SessionWarningSink } from "../../core/warnings/session.ts";
import type { CodexSubmissionOrder } from "./submission-order.ts";
import { unconfirmedPromptWarning } from "./warnings.ts";

// Recorded starts arrive within 100 ms. Five seconds tolerates a busy CLI while surfacing a missed Enter.
const confirmationMs = 5_000;

type Session = SessionWarningSink & {
  readonly elwoodSessionId: string;
  readonly closing: { readonly signal: AbortSignal };
};

type SubmissionOrder = PasteEnterOwner &
  Pick<CodexSubmissionOrder, "observeSubmit" | "claimReusedTurnId" | "hasUntrackedPredecessor">;

type Submission = {
  readonly requiresNewStart: boolean;
  readonly priorTurnId: string | undefined;
  /** Compared with the submit echo after Codex normalizes the pasted text. */
  readonly normalizedPromptDigest: string;
  timer?: NodeJS.Timeout;
};

export class CodexInputConfirmation implements PasteConfirmation {
  private readonly session: Session;
  private readonly order: SubmissionOrder;
  private readonly pending = new Set<Submission>();
  private latestPending: Submission | undefined;
  private turnActive = false;
  private nativeTurnId: string | undefined;
  private lastEndedTurnId: string | undefined;
  private lastSubmittedTurnId: string | undefined;
  private lastRejectedSubmitEchoTurnId: string | undefined;
  private verifiedStarts = 0;
  private distinctStarts = 0;
  constructor(session: Session, order: SubmissionOrder) {
    this.session = session;
    this.order = order;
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
    if (!this.turnActive) this.confirmUnambiguous();
    this.turnActive = true;
  }

  /** Called only for a fresh, verified start admitted by the adapter's native turn observer. */
  observeVerifiedRootStart(rootTurnId: string): void {
    if (rootTurnId === this.lastEndedTurnId || rootTurnId === this.nativeTurnId) return;
    this.verifiedStarts++;
    if (!this.turnActive || this.nativeTurnId !== undefined) {
      this.distinctStarts++;
      this.confirmUnambiguous();
    }
    // The first native ID after screen-only work can still belong to the predecessor.
    this.turnActive = true;
    this.nativeTurnId = rootTurnId;
  }

  /** True when the echo establishes current ownership. An older echo can confirm its Enter. */
  observeSubmit({ turnId, prompt }: { turnId: string; prompt: string }): boolean {
    let digest: string | undefined;
    const readDigest = () =>
      (digest ??= acceptanceSignalForSession(this.session).submittedDigest({
        hook_event_name: "UserPromptSubmit",
        prompt,
      }));
    const fromStop = this.order.claimReusedTurnId(turnId, readDigest);
    if (!fromStop && (turnId === this.lastEndedTurnId || turnId === this.lastSubmittedTurnId))
      return false;
    const ownsTurn = fromStop || this.order.observeSubmit(turnId, readDigest);
    const mayConfirmEarlier =
      !this.order.hasUntrackedPredecessor && turnId !== this.lastRejectedSubmitEchoTurnId;
    if ((ownsTurn || mayConfirmEarlier) && this.pending.size) {
      const normalizedPromptDigest = readDigest();
      const matches = (entry: Submission) =>
        (fromStop || entry.priorTurnId !== turnId) &&
        entry.normalizedPromptDigest === normalizedPromptDigest;
      const latest = this.latestPending;
      // A rejected echo can settle an earlier physical Enter while the successor keeps its timer.
      const match =
        ownsTurn && latest && matches(latest)
          ? latest
          : this.pending.values().find((entry) => entry !== latest && matches(entry));
      if (match) this.remove(match);
    }
    if (!ownsTurn) {
      this.lastRejectedSubmitEchoTurnId = turnId;
      return false;
    }
    this.turnActive = true;
    this.lastSubmittedTurnId = this.nativeTurnId = turnId;
    return true;
  }

  turnEnded(): void {
    // An end with no observed start can confirm one preceding Enter. An end
    // for a known turn never confirms a physical Enter that targets its successor.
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

  private remove(entry: Submission): void {
    if (this.latestPending === entry) this.latestPending = undefined;
    clearTimeout(entry.timer);
    this.pending.delete(entry);
  }

  /** A new native turn revokes retries for a paste that was meant to start it. */
  captureRecovery(recoveryCheck: RecoveryCheck, guidance: boolean): RecoveryCheck {
    // The first native ID during a screen-only turn can be the predecessor's delayed
    // start. Wait for a distinct start or submit echo before revoking this paste's retry.
    const needsDistinctStart = this.turnActive && (guidance || this.nativeTurnId === undefined);
    const generation = needsDistinctStart ? () => this.distinctStarts : () => this.verifiedStarts;
    const atPaste = generation();
    return { revoked: () => generation() !== atPaste || recoveryCheck.revoked() };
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
    const previous = this.latestPending;
    this.latestPending = entry;
    this.pending.add(entry);
    try {
      await this.order.enter(entry.normalizedPromptDigest, guidance, dispatch, prepared);
    } catch (error) {
      if (this.latestPending === entry && previous && this.pending.has(previous))
        this.latestPending = previous;
      this.remove(entry);
      throw error;
    }
    // The physical write can synchronously deliver the confirmation or close the session.
    if (!this.pending.has(entry)) return;
    entry.timer = outsideStopInput(() =>
      setTimeout(() => {
        this.remove(entry);
        runContained(() =>
          this.session.emitWarnings([
            unconfirmedPromptWarning(this.session.elwoodSessionId, confirmationMs),
          ]),
        );
      }, confirmationMs),
    );
    entry.timer.unref();
  }
}

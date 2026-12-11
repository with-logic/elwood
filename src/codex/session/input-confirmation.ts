/** Observe fresh turn evidence after a physical Codex prompt submission (PRD §5.3, §5.7). */
import { runContained } from "../../core/contained.ts";
import type {
  PasteConfirmation,
  PasteDispatch,
  PreparedPaste,
  RecoveryCheck,
} from "../../core/input/paste-guard.ts";
import { acceptanceSignalForSession } from "../../core/simple/acceptance-signal.ts";
import { outsideStopInput } from "../../core/stop-input.ts";
import type { SessionWarningSink } from "../../core/warnings/session.ts";
import { UnmatchedSubmitStarts } from "./unmatched-submit-starts.ts";

// Recorded starts arrive within 100 ms. Five seconds tolerates a busy CLI while surfacing a missed Enter.
const confirmationMs = 5_000;

type Session = SessionWarningSink & {
  readonly elwoodSessionId: string;
  readonly closing: { readonly signal: AbortSignal };
};

type Submission = {
  readonly requiresNewStart: boolean;
  readonly priorTurnId: string | undefined;
  /** Compared with the submit echo after Codex normalizes the pasted text. */
  readonly normalizedPromptDigest: string;
  timer?: NodeJS.Timeout;
};

export class CodexInputConfirmation implements PasteConfirmation {
  private readonly session: Session;
  private readonly pending = new Set<Submission>();
  private readonly unmatchedStarts = new UnmatchedSubmitStarts();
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

  /** A fresh submit echo confirms the oldest matching Enter whose prior turn differs from this one. */
  observeSubmit(turnId: string, prompt: string): void {
    if (turnId === this.lastEndedTurnId || turnId === this.lastSubmittedTurnId) return;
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
    if (match) this.remove(match);
    else this.unmatchedStarts.remember(turnId);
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
  }

  private confirmUnambiguous(unpairedEnd = false): void {
    // Only the native echo distinguishes overlapping physical submissions.
    if (this.pending.size > 1) return;
    const entry = this.pending.values().next().value;
    if (entry && !(unpairedEnd && entry.requiresNewStart)) this.remove(entry);
  }

  private remove(entry: Submission): void {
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
    this.pending.add(entry);
    try {
      await dispatch();
    } catch (error) {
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
            {
              elwoodSessionId: this.session.elwoodSessionId,
              agent: "codex",
              source: "lifecycle",
              code: "prompt_start_unconfirmed",
              raw: "prompt_start_unconfirmed",
              severity: "warning",
              message: `Elwood could not confirm whether Codex accepted the prompt within ${confirmationMs / 1_000} seconds of Enter. Check the composer before sending the prompt again.`,
            },
          ]),
        );
      }, confirmationMs),
    );
    entry.timer.unref();
  }
}

/** Observe fresh turn evidence after a physical Codex prompt submission (PRD §5.3, §5.7). */
import { runContained } from "../../core/contained.ts";
import type { PasteDispatch } from "../../core/input/paste-guard.ts";
import { acceptanceSignalForSession } from "../../core/simple/acceptance-signal.ts";
import { outsideStopInput } from "../../core/stop-input.ts";
import type { SessionWarningSink } from "../../core/warnings/session.ts";

// Recorded starts arrive within 100 ms. Five seconds tolerates a busy CLI while surfacing a missed Enter.
const confirmationMs = 5_000;

type Session = SessionWarningSink & {
  readonly stopCompletion: { readonly enteredFromLiveStop: boolean };
  readonly elwoodSessionId: string;
  readonly closing: { readonly signal: AbortSignal };
};

type Submission = {
  readonly requiresNewStart: boolean;
  readonly enteredFromLiveStop: boolean;
  readonly duringUnidentifiedTurn: boolean;
  readonly digest: string;
  timer?: NodeJS.Timeout;
};

export class CodexInputConfirmation {
  private readonly session: Session;
  private readonly pending = new Set<Submission>();
  private active = false;
  private nativeTurnId: string | undefined;
  private lastEndedId: string | undefined;
  private lastSubmitId: string | undefined;
  private verifiedStarts = 0;
  private distinctStarts = 0;
  // Retain only the latest successor after its warning. A timeout never releases the queue.
  private successor: Submission | undefined;

  get awaitsSuccessor(): boolean {
    return this.successor !== undefined;
  }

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

  acceptsStop(turnId: string): boolean {
    return (
      turnId !== this.lastEndedId &&
      (this.nativeTurnId === undefined || turnId === this.nativeTurnId)
    );
  }

  observeWorking(): void {
    if (!this.active) this.confirmOldest();
    this.active = true;
  }

  /** Called only for a fresh, verified start admitted by the adapter's native turn observer. */
  observeVerifiedStart(turnId: string): void {
    if (turnId === this.lastEndedId || turnId === this.nativeTurnId) return;
    this.verifiedStarts++;
    if (!this.active || this.nativeTurnId !== undefined) {
      this.distinctStarts++;
      this.confirmOldest();
    }
    // After a screen-only start, this ID could still belong to the rendered turn.
    // Its submit echo can identify which physical Enter Codex accepted.
    this.active = true;
    this.nativeTurnId = turnId;
  }

  observeSubmit(turnId: string, prompt: string): void {
    if (turnId === this.lastEndedId || turnId === this.lastSubmitId) return;
    const distinct =
      !this.active || (this.nativeTurnId !== undefined && this.nativeTurnId !== turnId);
    if (this.pending.size || this.successor) {
      const digest = acceptanceSignalForSession(this.session).submittedDigest({
        hook_event_name: "UserPromptSubmit",
        prompt,
      });
      const matches = (entry: Submission) =>
        (distinct || entry.duringUnidentifiedTurn) && entry.digest === digest;
      const match = this.pending.values().find(matches);
      if (match) this.confirm(match);
      else if (this.successor && matches(this.successor)) this.confirm(this.successor);
    }
    this.active = true;
    this.lastSubmitId = this.nativeTurnId = turnId;
  }

  turnEnded(): void {
    // An end with no observed start can confirm one preceding Enter. An end
    // for a known turn never confirms a physical Enter that targets its successor.
    if (!this.active) this.confirmOldest(true);
    this.lastEndedId = this.nativeTurnId ?? this.lastEndedId;
    this.active = false;
    this.nativeTurnId = undefined;
  }

  /** The render watcher proves fresh working-to-idle or a fresh interrupt after this Enter. */
  confirmStopRender(): void {
    if (this.successor?.enteredFromLiveStop) this.confirm(this.successor);
  }

  private confirmOldest(unpairedEnd = false): void {
    const entry = this.pending.values().next().value ?? this.successor;
    if (entry && !(unpairedEnd && entry.requiresNewStart)) this.confirm(entry);
  }

  private confirm(entry: Submission): void {
    if (this.successor === entry) this.successor = undefined;
    this.remove(entry);
  }

  private remove(entry: Submission): void {
    clearTimeout(entry.timer);
    this.pending.delete(entry);
  }

  /** A new native turn revokes retries for a paste that was meant to start it. */
  captureRecovery(
    recoveryCheck: { revoked(): boolean },
    guidance: boolean,
  ): { revoked(): boolean } {
    // The first native ID during a screen-only turn may just corroborate that turn.
    // Guidance can still need its Enter. An ordinary prompt is intended to start a new turn.
    const generation =
      guidance && this.active ? () => this.distinctStarts : () => this.verifiedStarts;
    const atPaste = generation();
    return { revoked: () => generation() !== atPaste || recoveryCheck.revoked() };
  }
  /** Each prompt's first physical Enter owns one deadline, including inside a prior turn's Stop. */
  observePaste(forward: PasteDispatch, payload: string, guidance: boolean): PasteDispatch {
    let entered = false;
    return (data, dispatch) => {
      if (data !== "\r" || entered) return forward(data, dispatch);
      entered = true;
      return forward(data, () => this.observeEnter(dispatch, guidance, payload));
    };
  }

  private async observeEnter(
    dispatch: () => void | Promise<void>,
    guidance: boolean,
    payload: string,
  ): Promise<void> {
    if ((guidance && this.active) || this.session.closing.signal.aborted) return dispatch();
    const entry: Submission = {
      requiresNewStart: this.active || this.awaitsSuccessor,
      duringUnidentifiedTurn: this.active && this.nativeTurnId === undefined,
      enteredFromLiveStop: this.session.stopCompletion.enteredFromLiveStop,
      digest: acceptanceSignalForSession(this.session).pastedDigest(payload),
    };
    const previous = this.successor;
    if (entry.requiresNewStart) this.successor = entry;
    this.pending.add(entry);
    try {
      await dispatch();
    } catch (error) {
      if (this.successor === entry) this.successor = previous;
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
              message: `Codex showed no turn within ${confirmationMs / 1_000} seconds of the prompt's Enter. Check the composer before sending the prompt again.`,
            },
          ]),
        );
      }, confirmationMs),
    );
    entry.timer.unref();
  }
}

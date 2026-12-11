/** Observe fresh turn evidence after a physical Codex prompt submission (PRD §5.3, C-CODEX-30). */
import { runContained } from "../../core/contained.ts";
import type { PasteDispatch } from "../../core/input/paste-guard.ts";
import { digestPrompt } from "../../core/input/prompt-digest.ts";
import { outsideStopInput } from "../../core/stop-input.ts";
import type { SessionWarningSink } from "../../core/warnings/session.ts";
import { normalizeCodexPastedPayload } from "../input-text.ts";

// Recorded starts arrive within 100 ms. Five seconds tolerates a busy CLI while surfacing a missed Enter.
const confirmationMs = 5_000;

type Session = SessionWarningSink & {
  readonly elwoodSessionId: string;
  readonly closing: { readonly signal: AbortSignal };
};

type NativeStart =
  | { readonly turnId: string; readonly source: "rollout" }
  | { readonly turnId: string; readonly source: "hook"; readonly prompt: string };

type Submission = {
  readonly enteredDuringTurn: boolean;
  readonly digest: string;
  timer?: NodeJS.Timeout;
};

export class CodexInputConfirmation {
  private readonly session: Session;
  private readonly pending = new Set<Submission>();
  private active = false;
  private nativeTurnId: string | undefined;
  private rolloutStarts = 0;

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

  /** A hook, rollout start and working frame can all describe the same turn. */
  turnStarted(native?: NativeStart): void {
    const turnId = native?.turnId;
    if (native?.source === "rollout") this.rolloutStarts += 1;
    const newNativeTurn =
      turnId !== undefined && this.nativeTurnId !== undefined && turnId !== this.nativeTurnId;
    if (!this.active || newNativeTurn) {
      if (native?.source !== "hook") this.confirmOldest();
      else if (this.pending.size) {
        const digest = digestPrompt(native.prompt);
        const match = this.pending.values().find((entry) => entry.digest === digest);
        if (match) this.remove(match);
      }
    }
    this.active = true;
    if (turnId !== undefined) this.nativeTurnId = turnId;
  }

  turnEnded(): void {
    // An end with no observed start can confirm one preceding Enter. An end
    // for a known turn never confirms a physical Enter that targets its successor.
    if (!this.active) this.confirmOldest(true);
    this.active = false;
    this.nativeTurnId = undefined;
  }

  private confirmOldest(unpairedEnd = false): void {
    const entry = this.pending.values().next().value;
    if (entry && !(unpairedEnd && entry.enteredDuringTurn)) this.remove(entry);
  }

  private remove(entry: Submission): void {
    clearTimeout(entry.timer);
    this.pending.delete(entry);
  }

  /** A new native turn revokes retries for a paste that was meant to start it. */
  captureRecovery(hook: { revoked(): boolean }): { revoked(): boolean } {
    if (this.active) return hook;
    const startsAtPaste = this.rolloutStarts;
    return { revoked: () => this.rolloutStarts !== startsAtPaste || hook.revoked() };
  }

  /** Each prompt's first physical Enter owns one deadline, including inside a prior turn's Stop. */
  observePaste(forward: PasteDispatch, payload: string, guidance: boolean): PasteDispatch {
    const digest = digestPrompt(normalizeCodexPastedPayload(payload));
    let entered = false;
    return (data, dispatch) => {
      if (data !== "\r" || entered) return forward(data, dispatch);
      entered = true;
      return forward(data, () => this.observeEnter(dispatch, guidance, digest));
    };
  }

  private async observeEnter(
    dispatch: () => void | Promise<void>,
    guidance: boolean,
    digest: string,
  ): Promise<void> {
    if ((guidance && this.active) || this.session.closing.signal.aborted) return dispatch();
    const entry: Submission = { enteredDuringTurn: this.active, digest };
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
              code: "input_not_delivered",
              raw: "input_not_delivered",
              severity: "warning",
              message:
                "Codex showed no turn within five seconds of the prompt's Enter. Check the composer before sending the prompt again.",
            },
          ]),
        );
      }, confirmationMs),
    );
    entry.timer.unref();
  }
}

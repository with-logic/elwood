/** Observe fresh turn evidence after a physical Codex prompt submission (PRD §5.3, C-CODEX-30). */
import { runContained } from "../../core/contained.ts";
import type { PasteDispatch } from "../../core/input/paste-guard.ts";
import type { SessionWarningSink } from "../../core/warnings/session.ts";

const confirmationMs = 5_000;

type Session = SessionWarningSink & {
  readonly elwoodSessionId: string;
  readonly closing: { readonly signal: AbortSignal };
};

export class CodexInputConfirmation {
  private readonly session: Session;
  private readonly deadlines = new Set<NodeJS.Timeout>();
  private generation = 0;
  private active = false;
  private rolloutStarts = 0;

  constructor(session: Session) {
    this.session = session;
    session.closing.signal.addEventListener("abort", () => this.clear(), { once: true });
  }

  turnStarted(source?: "rollout"): void {
    if (source === "rollout") this.rolloutStarts += 1;
    this.active = true;
    this.clear();
  }

  turnEnded(): void {
    this.active = false;
    this.clear();
  }

  /** A new native turn revokes retries for a paste that was meant to start it. */
  captureRecovery(hook: { revoked(): boolean }): { revoked(): boolean } {
    if (this.active) return hook;
    const startsAtPaste = this.rolloutStarts;
    return { revoked: () => this.rolloutStarts !== startsAtPaste || hook.revoked() };
  }

  private clear(): void {
    this.generation += 1;
    for (const timer of this.deadlines) clearTimeout(timer);
    this.deadlines.clear();
  }

  /** Only the first Enter starts a deadline. Recovery Enter and guidance within a turn do not. */
  observePaste(forward: PasteDispatch): PasteDispatch {
    let entered = false;
    return (data, dispatch) => {
      if (data !== "\r" || entered) return forward(data, dispatch);
      entered = true;
      return forward(data, () => this.observeEnter(dispatch));
    };
  }

  private async observeEnter(dispatch: () => void | Promise<void>): Promise<void> {
    if (this.active || this.session.closing.signal.aborted) return dispatch();
    const generation = this.generation;
    await dispatch();
    // A turn boundary or shutdown can arrive during the write itself.
    if (this.generation !== generation) return;
    const deadline = setTimeout(() => {
      this.deadlines.delete(deadline);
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
    }, confirmationMs);
    this.deadlines.add(deadline);
    deadline.unref();
  }
}

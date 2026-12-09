/** Observe native submit/Stop order for paste recovery and confirmation (PRD §5.3, C-API-31/77). */
import type { PasteGuard, RecoveryComposer } from "../../core/input/index.ts";
import { isNativePromptSubmit } from "../../core/simple/acceptance-signal.ts";
import { captureRenderProgress, subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { SessionStatusEmitter } from "./status-wiring.ts";

export class PasteRecoveryRevocation {
  private generation = 0;
  private nativeSubmissionCount = 0;
  private lastBoundary: "clear" | "submit" | "paired-stop" = "clear";

  get nativeSubmissions(): number {
    return this.nativeSubmissionCount;
  }

  /** Read during synchronous Stop delivery, after this session's permanent hook listener. */
  get stopFollowsSubmit(): boolean {
    return this.lastBoundary === "paired-stop";
  }

  constructor(events: SessionStatusEmitter, closing: AbortSignal) {
    const unsubscribe = events.on("hook", (event) => {
      // Conservative revocation, not proof of prompt/turn correlation.
      if (event.hook_event_name === "UserPromptSubmit") this.generation += 1;
      if (isNativePromptSubmit(event)) {
        this.nativeSubmissionCount += 1;
        this.lastBoundary = "submit";
      } else if (event.hook_event_name === "Stop") {
        // A CLI failure may omit its Stop. Multiple submits therefore reserve only the next Stop.
        this.lastBoundary = this.lastBoundary === "submit" ? "paired-stop" : "clear";
      }
    });
    closing.addEventListener("abort", unsubscribe, { once: true });
  }

  /** Share native-frame and ownership captures with every queued paste. */
  createGuard(
    terminal: ElwoodTerminal,
    composer: () => RecoveryComposer,
    blocked: () => boolean,
    beforeEnter: () => void,
  ): PasteGuard {
    return {
      beforeEnter,
      subscribeRender: (listener) => subscribeRender(terminal, listener),
      captureRecovery: () => this.captureRevocationGuard(),
      captureRenderProgress: () => captureRenderProgress(terminal, "pty"),
      prepareStaged: (payload) => composer().prepareStaged(payload),
      emptyFrame: () => composer().emptyFrame(),
      workingEmptyFrame: () => composer().workingEmptyFrame?.(),
      blocked,
    };
  }

  /** Capture before paste so a hook during the physical Enter cannot be missed. */
  captureRevocationGuard() {
    const generation = this.generation;
    return { revoked: () => generation !== this.generation };
  }
}

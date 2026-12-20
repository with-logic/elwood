/** Revoke paste recovery on native submission (PRD §5.3, C-API-31). */
import type { NativeComposerInput, PasteGuard } from "../../core/input/index.ts";
import { captureRenderProgress, subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { SessionStatusEmitter } from "./status-wiring.ts";

export class PasteSubmissionTracker {
  private generation = 0;
  constructor(events: SessionStatusEmitter, closing: AbortSignal) {
    const unsubscribe = events.on("hook", (event) => {
      // Conservative revocation, not proof of prompt/turn correlation.
      if (event.hook_event_name === "UserPromptSubmit") this.generation += 1;
    });
    closing.addEventListener("abort", unsubscribe, { once: true });
  }

  /** Share native-frame and ownership captures with every queued paste. */
  createGuard(
    terminal: ElwoodTerminal,
    composer: () => NativeComposerInput,
    blocked: () => boolean,
    beforeEnter: () => void,
  ): PasteGuard {
    return {
      beforeEnter,
      subscribeRender: (listener) => subscribeRender(terminal, listener),
      captureRecovery: () => this.captureRevocationGuard(),
      captureRenderProgress: () => captureRenderProgress(terminal, "pty"),
      draftText: (payload) => composer().draftText?.(payload) ?? payload,
      prepareStaged: (payload) => composer().prepareStaged(payload),
      prepareUncheckedDraft: (payload) => {
        const { matchesVisibleDraft, prepareStaged, renderedPasteMarker, idleComposer } =
          composer();
        if (!(matchesVisibleDraft && idleComposer?.())) return undefined;
        const marker = renderedPasteMarker?.(payload);
        const idle = prepareStaged(marker ?? payload);
        return () => idle() && matchesVisibleDraft(payload, marker);
      },
      emptyFrame: () => composer().emptyFrame(),
      workingEmptyFrame: () => composer().workingEmptyFrame?.(),
      queuePrompt: (payload) => composer().queuePrompt?.(payload),
      blocked,
    };
  }

  /** Capture before paste so a hook during the physical Enter cannot be missed. */
  captureRevocationGuard() {
    const generation = this.generation;
    return { revoked: () => generation !== this.generation };
  }
}

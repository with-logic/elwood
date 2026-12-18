/** Recognize a delayed Claude Stop from accepted main submit hooks (PRD §6.5, C-HOOK-11). */
import type { ClaudeEventMap } from "../../core/types.ts";
import type { TypedEmitter } from "../../events/emitter.ts";

const maxPromptIds = 1_024;
const maxIdLength = 1_024;

export class ClaudeStopHistory {
  private readonly accepted = new Set<string>();
  private current: string | undefined;
  private received = 0;
  private settledThrough = 0;

  constructor(emitter: TypedEmitter<ClaudeEventMap>) {
    emitter.on("status", ({ status }) => {
      if (status === "ready") {
        // An older submit handler can still finish. Its ID belongs only in history.
        this.current = undefined;
        this.settledThrough = this.received;
      }
    });
  }

  /** Record arrival order before observers run. A blocked submit never becomes the owner. */
  captureSubmit(promptId: string | undefined): () => void {
    const order = ++this.received;
    const id = promptId !== undefined && promptId.length <= maxIdLength ? promptId : undefined;
    return () => {
      if (id !== undefined && this.accepted.size < maxPromptIds) this.accepted.add(id);
      if (order > this.settledThrough) {
        this.settledThrough = order;
        this.current = id;
      }
    };
  }

  /** A queued turn can have a new ID with no submit hook. A mismatch alone proves nothing. */
  isEarlier(promptId: string | undefined): boolean {
    return (
      this.current !== undefined &&
      promptId !== undefined &&
      promptId !== this.current &&
      this.accepted.has(promptId)
    );
  }
}

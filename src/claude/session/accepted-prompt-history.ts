/** Recognize a delayed Claude Stop from accepted main submit hooks (PRD §6.5, C-HOOK-11). */
import type { ClaudeEventMap } from "../../core/types.ts";
import type { TypedEmitter } from "../../events/emitter.ts";

const maxPromptIds = 1_024;
const maxIdLength = 1_024;

export class ClaudeAcceptedPromptHistory {
  private readonly accepted = new Map<string, number>();
  private firstExcluded = Number.POSITIVE_INFINITY;
  private current: string | undefined;
  private received = 0;
  private latestAccepted = 0;

  constructor(emitter: TypedEmitter<ClaudeEventMap>) {
    emitter.on("status", ({ status }) => {
      // A newer submit still awaiting its handler can take over after this rendered end.
      if (status === "ready") this.current = undefined;
    });
  }

  /** Record arrival order before observers run. A blocked submit never becomes the owner. */
  captureSubmit(promptId: string | undefined): () => void {
    const order = ++this.received;
    const id = promptId !== undefined && promptId.length <= maxIdLength ? promptId : undefined;
    return () => {
      if (id !== undefined && order < this.firstExcluded) this.remember(id, order);
      if (order > this.latestAccepted) {
        this.latestAccepted = order;
        this.current = id;
      }
    };
  }

  /** At capacity only a handler already in flight can displace a later ID. */
  private remember(id: string, order: number): void {
    const first = this.accepted.get(id);
    if (first === undefined && this.accepted.size === maxPromptIds) {
      let last = id;
      this.firstExcluded = order;
      for (const [key, arrival] of this.accepted) {
        if (arrival > this.firstExcluded) {
          this.firstExcluded = arrival;
          last = key;
        }
      }
      if (last === id) return;
      this.accepted.delete(last);
    }
    this.accepted.set(id, Math.min(first ?? order, order));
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

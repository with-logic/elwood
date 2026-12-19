/** Identify delayed Claude Stops from accepted main submits (PRD §6.5, C-HOOK-11). */
import { boundedClaudePromptId } from "../../hooks/prompt-id.ts";

const maxIds = 1_024;

export class AcceptedPrompts {
  private readonly recent = new Set<string>();
  private readonly pending = new Set<string>();
  private current: string | undefined;
  private submitArrival = 0;
  private latestAcceptedArrival = 0;
  private disposed = false;

  /** Reserve a new main submit before listeners run. An active or pending ID is a note.
   * If a callback is returned, settle it once with the listener decision. A dispatch
   * failure permits the prompt. A blocked prompt releases its ID without taking over. */
  captureSubmit(promptId: string | undefined) {
    if (this.disposed) return undefined;
    const id = boundedClaudePromptId(promptId) || undefined;
    if (id && (id === this.current || this.pending.has(id))) return undefined;
    if (id) this.pending.add(id);
    const order = ++this.submitArrival;
    return (blocked: boolean) => {
      if (id) this.pending.delete(id);
      if (this.disposed || blocked) return;
      if (id) {
        this.recent.delete(id);
        this.recent.add(id);
        if (this.recent.size > maxIds) this.recent.delete(this.recent.values().next().value!);
      }
      // A late answer still identifies its Stop, but cannot replace a later accepted submit.
      if (order <= this.latestAcceptedArrival) return;
      this.latestAcceptedArrival = order;
      this.current = id;
    };
  }

  /** A write during Stop can be guidance. Even an unnamed Stop predates the new
   * prompt if an accepted main submit also arrived during its callbacks. */
  captureEarlierStop(id: string | undefined) {
    const arrivalAtStop = this.submitArrival;
    const earlier = this.isEarlier(id);
    return (submitted: boolean) =>
      earlier || this.isEarlier(id) || (submitted && this.latestAcceptedArrival > arrivalAtStop);
  }

  /** A queued turn can use a fresh ID without a submit. A mismatch alone proves nothing. */
  isEarlier(id: string | undefined): boolean {
    return (
      id !== undefined && this.current !== undefined && id !== this.current && this.recent.has(id)
    );
  }

  dispose(): void {
    this.disposed = true;
    this.pending.clear();
    this.recent.clear();
    this.end();
  }

  end(): void {
    this.current = undefined;
  }
}

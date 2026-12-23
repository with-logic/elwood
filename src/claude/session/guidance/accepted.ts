/**
 * Track accepted main prompts for the Claude guidance ledger (PRD §6.5, C-HOOK-11).
 */
import { boundedClaudePromptId } from "../../hooks/prompt-id.ts";

const maxIds = 1_024;

/** The caller handler's answer to one main `UserPromptSubmit`. Call it exactly once. True when
 * that prompt starts a new turn. */
export type SubmitAnswer = (blocked: boolean) => boolean;

/** Keep the same object through acceptance so pending answers reach their own turn. */
export class PromptGuidance {
  screening = 0;
  queued = false;
}

export class AcceptedPrompts {
  private readonly recent = new Set<string>();
  private readonly pending = new Map<string, PromptGuidance>();
  private current: string | undefined;
  private submitArrival = 0;
  private latestAcceptedArrival = 0;
  private disposed = false;

  pendingGuidance(id: string): PromptGuidance | undefined {
    return this.pending.get(id);
  }

  /** Reserve a new main submit before listeners run. An active or pending ID is a note.
   * If a callback is returned, settle it once with the listener decision. A dispatch
   * failure permits the prompt. Only a new owner returns its guidance. */
  captureSubmit(promptId: string | undefined) {
    if (this.disposed) return undefined;
    const id = boundedClaudePromptId(promptId) || undefined;
    if (id && (id === this.current || this.pending.has(id))) return undefined;
    const guidance = new PromptGuidance();
    if (id) this.pending.set(id, guidance);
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
      return guidance;
    };
  }

  /** Recheck named Stops in case a pending successor was accepted during callbacks.
   * A new submit received and accepted during callbacks supersedes even an unnamed Stop. */
  captureEarlierStop(id: string | undefined) {
    const arrivalAtStop = this.submitArrival;
    const earlier = this.isEarlier(id);
    return () => earlier || this.isEarlier(id) || this.latestAcceptedArrival > arrivalAtStop;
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

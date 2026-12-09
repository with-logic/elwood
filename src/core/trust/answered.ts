/**
 * Whether a trust hold's prompt was answered and no frame has drawn it since. From the
 * initial-readiness backstop, such a hold no longer holds readiness or queued input, so a CLI
 * whose composer Elwood cannot verify still gets its input; the prompt's return holds again
 * (PRD §5.3, §5.4, C-API-76, C-TRUST-01).
 */
import type { Episode } from "./types.ts";

/** What startup automation holds: input, and a trust prompt a person must answer. */
export type AutomationHolds = {
  readonly inputBlocking: boolean;
  readonly blockedPrompt: string | undefined;
};

/** A trust hold seen from the backstop: once its answered prompt has gone, it holds nothing. */
export function holdsFromBackstop(
  trust: AutomationHolds,
  answeredPromptGone: boolean,
): AutomationHolds {
  return answeredPromptGone ? { inputBlocking: false, blockedPrompt: undefined } : trust;
}

export class AnsweredPrompt {
  /** Raw caller input or a host's accepted answer reached the prompt this hold is for. */
  private hostAnswered = false;
  private key: string | undefined;
  private drawn = false;

  /** Each trust view: the key of the prompt it draws, or none. */
  frame(key: string | undefined): void {
    // Another prompt, or this one drawn again after its answer left, needs an answer of its own.
    const returned = this.hostAnswered && !this.drawn;
    if (key !== undefined && (key !== this.key || returned)) this.hostAnswered = false;
    if (key !== undefined) this.key = key;
    this.drawn = key !== undefined;
  }

  /** Raw caller input or a host's accepted `answerDialog()` answer reached the hold. */
  answeredByHost(): void {
    this.hostAnswered = true;
  }

  /**
   * The prompt is not drawn, and the host answered it, or Elwood's confirming write
   * fulfilled for an attempt that still waits for verified clearance (C-TRUST-01).
   */
  gone(episode: Episode | undefined): boolean {
    if (this.drawn) return false;
    const confirmed = episode?.attempt !== undefined && episode.phase.confirmationWriteFulfilled;
    return this.hostAnswered || confirmed;
  }
}

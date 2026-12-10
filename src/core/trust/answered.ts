/**
 * Whether a trust hold's prompt was answered and no frame has drawn it since. From the
 * initial-readiness backstop, such a hold no longer holds readiness or queued input, so a CLI
 * whose composer Elwood cannot verify still gets its input; the prompt's return holds again
 * (PRD §5.3, §5.4, C-API-76, C-TRUST-01).
 */
import type { ElwoodAgentKind } from "../activity/index.ts";
import type { TrustPromptIdFor } from "./prompts.ts";
import { suspendAnswer } from "./step.ts";
import type { Episode } from "./types.ts";

/** What startup automation holds: input, and one of agent `A`'s trust prompts a person must answer. */
export type AutomationHolds<A extends ElwoodAgentKind = ElwoodAgentKind> = {
  readonly inputBlocking: boolean;
  readonly blockedPrompt: TrustPromptIdFor<A> | undefined;
};

/** A trust hold seen from the backstop: once its answered prompt has gone, it holds nothing. */
export function holdsFromBackstop<A extends ElwoodAgentKind>(
  trust: AutomationHolds<A>,
  answeredPromptGone: boolean,
): AutomationHolds<A> {
  return answeredPromptGone ? { inputBlocking: false, blockedPrompt: undefined } : trust;
}

export class AnsweredPrompt {
  /** Raw caller input or a host's accepted answer reached the prompt this hold is for. */
  private hostAnswered = false;
  private key: string | undefined;
  private drawn = false;

  /**
   * Each trust view: the key of the prompt it draws, or none, and the gate's episode. A prompt
   * drawn again after frames without it, like another prompt, needs an answer of its own: the
   * host's earlier answer no longer counts, nor does Elwood's for that episode's gate.
   */
  frame(key: string | undefined, episode?: Episode): void {
    const returned = key !== undefined && key === this.key && !this.drawn;
    if (key !== undefined && (key !== this.key || returned)) this.hostAnswered = false;
    if (returned && episode?.candidate.key === key) suspendAnswer(episode.phase);
    if (key !== undefined) this.key = key;
    this.drawn = key !== undefined;
  }

  /**
   * Raw caller input or a host's accepted `answerDialog()` answer reached the hold. Only input
   * while a frame draws the prompt reaches it: input to another screen answers nothing.
   */
  answeredByHost(): void {
    if (this.drawn) this.hostAnswered = true;
  }

  /**
   * Whether the prompt has gone answered. While a frame draws it, it has not. Once none does,
   * it has if the host answered it, or if Elwood's answer stands for an attempt that still
   * waits for verified clearance: its latest write confirmed and fulfilled, with no later
   * write and no return of the prompt since (`TrustPhase.answerStands`, C-TRUST-01).
   */
  gone(episode: Episode | undefined): boolean {
    if (this.drawn) return false;
    return this.hostAnswered || (episode?.attempt !== undefined && episode.phase.answerStands);
  }
}

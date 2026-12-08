/**
 * Preserve an attention episode until verified idle evidence (PRD §5.3, C-ATTN-02). The frame
 * the readiness backstop releases held input onto ends the episode, and reads as the composer
 * that input goes to (C-API-76).
 */
import type { ScreenFactReading } from "../../core/screen-facts.ts";
import type { TrustClearance } from "../../core/trust/clearance.ts";

/** The frame's holds outside its facts. */
export type AttentionClearanceHolds = {
  readonly automationInputBlocking: boolean;
  /** This frame took the backstop's release (C-API-76). */
  readonly releasedOnThisFrame?: boolean;
};

export function createAttentionClearance(isIdleComposer: TrustClearance) {
  let held = false;
  return (
    reading: ScreenFactReading,
    text: string,
    { automationInputBlocking, releasedOnThisFrame = false }: AttentionClearanceHolds,
  ): ScreenFactReading => {
    const { facts } = reading;
    if (releasedOnThisFrame) {
      held = false;
      return { ...reading, facts: { ...facts, composer_visible: true } };
    }
    if (facts.blocking_prompt_visible || automationInputBlocking) held = true;
    if (!(held && facts.composer_visible)) return reading;
    if (!(facts.blocking_prompt_visible || facts.working_visible) && isIdleComposer(text)) {
      if (!automationInputBlocking) held = false;
      return reading;
    }
    return {
      facts: { ...facts, composer_visible: false },
      matched: reading.matched.filter((rule) => rule.fact !== "composer_visible"),
    };
  };
}

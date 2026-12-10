/**
 * Startup automation that holds nothing until a test sets its holds. No trust prompt it stands
 * for was answered, so the backstop sees its holds as they are (PRD §5.3, C-API-76).
 */
import type { ElwoodAgentKind } from "../../src/core/activity/index.ts";
import type { TrustPromptIdFor } from "../../src/core/trust/prompts.ts";
import type { StartupAutomationState } from "../../src/runtime/session/startup-lifetime.ts";

/** Idle automation for agent `A`, whose blocked prompt can only be one of `A`'s trust prompts. */
export function idleStartupAutomation<A extends ElwoodAgentKind = ElwoodAgentKind>(
  dispose: () => void = () => {},
) {
  return {
    inputBlocking: false as boolean,
    blockedPrompt: undefined as TrustPromptIdFor<A> | undefined,
    dispose,
    get fromBackstop() {
      return this;
    },
  } satisfies StartupAutomationState<A>;
}

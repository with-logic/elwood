/**
 * Startup automation that holds nothing until a test sets its holds. No trust prompt it stands
 * for was answered, so the backstop sees its holds as they are (PRD §5.3, C-API-76).
 */
import type { StartupAutomationState } from "../../src/runtime/session/startup-lifetime.ts";

export function idleStartupAutomation(dispose: () => void = () => {}) {
  return {
    inputBlocking: false as boolean,
    blockedPrompt: undefined as string | undefined,
    dispose,
    get fromBackstop() {
      return this;
    },
  } satisfies StartupAutomationState;
}

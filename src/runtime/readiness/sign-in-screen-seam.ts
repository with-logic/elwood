/**
 * A test seam that hides the agent's sign-in screens from the rule that gives the startup
 * reports fixed text (PRD §5.4, C-ATTN-06), so a real CLI's sign-in page stands in for a screen
 * Elwood does not recognize that shows a credential (C-E2E-53). The startup denylist still
 * matches the page, so held input is never written to it.
 */
import type { ElwoodTerminal } from "../../terminal/headless.ts";

export type SignInScreen = (frame: string, terminal?: ElwoodTerminal) => boolean;

let hidden = false;

export function setSignInScreensHiddenForTests(next: boolean): void {
  hidden = next;
}

export function resetSignInScreenSeamForTests(): void {
  hidden = false;
}

/** Whether `frame` is one of the agent's sign-in screens for the reports, unless a test hides them. */
export function signInScreenUnlessHidden(
  signInScreen: SignInScreen,
  frame: string,
  terminal?: ElwoodTerminal,
): boolean {
  return !hidden && signInScreen(frame, terminal);
}

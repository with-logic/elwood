/** Remember native credential screens for startup diagnostics and forced prompt input (C-ATTN-06, C-API-78). */

import { settledCursorVisible } from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { type SignInScreen, signInScreenUnlessHidden } from "../readiness/sign-in-screen-seam.ts";

type CredentialTarget = {
  held: boolean;
  readonly matches: (terminal: ElwoodTerminal, frame: TerminalSnapshot) => boolean;
};
const targets = new WeakMap<ElwoodTerminal["xterm"], CredentialTarget>();

export function bindCredentialTarget(
  match: SignInScreen,
  startupMatch: SignInScreen,
  onStartupSignIn?: () => void,
) {
  let startupSignIn = false;
  const matchesByFrame = new WeakMap<TerminalSnapshot, boolean>();
  const target: CredentialTarget = {
    held: false,
    matches(terminal, frame) {
      const known = matchesByFrame.get(frame);
      if (known !== undefined) return known;
      const matched = match(frame.text, terminal);
      matchesByFrame.set(frame, matched);
      return matched;
    },
  };
  return {
    seenAtStartup: () => startupSignIn,
    observe(
      terminal: ElwoodTerminal,
      frame: TerminalSnapshot | undefined,
      fromPty: boolean,
      watchingStartup: boolean,
    ) {
      if (!frame) return;
      const matches = () => target.matches(terminal, frame);
      if (fromPty) {
        targets.set(terminal.xterm, target);
        target.held ||= matches();
      }
      const screenAtStartup = startupMatch === match ? matches : startupMatch;
      if (
        watchingStartup &&
        !startupSignIn &&
        signInScreenUnlessHidden(screenAtStartup, frame.text, terminal)
      ) {
        startupSignIn = true;
        onStartupSignIn?.();
      }
    },
  };
}

/** A non-credential native composer clears the hold after a credential screen erases itself. */
export function credentialTargetHeld(
  terminal: ElwoodTerminal,
  frame: TerminalSnapshot | undefined,
  composerRecognized: boolean,
): boolean {
  const target = targets.get(terminal.xterm);
  if (!target) return false;
  if (frame && (!target.held || composerRecognized)) target.held = target.matches(terminal, frame);
  return target.held;
}

/** Force still needs a settled PTY frame that accepts native bracketed text input. */
export function forceInputEvidence(
  terminal: ElwoodTerminal,
  frame: TerminalSnapshot | undefined,
  held: boolean,
  composerRecognized: boolean,
) {
  const credentialHeld = credentialTargetHeld(terminal, frame, composerRecognized && !held);
  const skipUnfamiliar =
    frame !== undefined &&
    !held &&
    !credentialHeld &&
    terminal.xterm.modes.bracketedPasteMode &&
    settledCursorVisible(terminal.xterm);
  return { credentialHeld, skipUnfamiliar };
}

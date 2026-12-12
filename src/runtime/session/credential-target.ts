/** Remember native credential screens for startup diagnostics and forced prompt input (C-ATTN-06, C-API-78). */

import { settledCursorVisible } from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { type SignInScreen, signInScreenUnlessHidden } from "../readiness/sign-in-screen-seam.ts";

type CredentialTarget = {
  held: boolean;
  readonly matches: (terminal: ElwoodTerminal, frame: TerminalSnapshot) => boolean;
};
const targets = new WeakMap<ElwoodTerminal["xterm"], CredentialTarget>();

/** Forced-input protection and startup redaction may use distinct matchers (Codex). */
export function bindCredentialTarget({
  blocksForce,
  redactsStartup,
  onStartupSignIn,
}: {
  readonly blocksForce: SignInScreen;
  readonly redactsStartup: SignInScreen;
  readonly onStartupSignIn: (() => void) | undefined;
}) {
  let startupSignIn = false;
  const matchesByFrame = new WeakMap<TerminalSnapshot, boolean>();
  const target: CredentialTarget = {
    held: false,
    matches(terminal, frame) {
      const known = matchesByFrame.get(frame);
      if (known !== undefined) return known;
      const matched = blocksForce(frame.text, terminal);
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
      const screenAtStartup = redactsStartup === blocksForce ? matches : redactsStartup;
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

/** Verified composer evidence clears the hold even when a transcript quotes a credential label. */
export function credentialTargetHeld(
  terminal: ElwoodTerminal,
  frame: TerminalSnapshot | undefined,
  composerRecognized: boolean,
): boolean {
  const target = targets.get(terminal.xterm);
  if (!target) return false;
  if (composerRecognized) target.held = false;
  else if (frame) target.held ||= target.matches(terminal, frame);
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

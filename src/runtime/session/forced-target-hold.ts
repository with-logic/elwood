/** Remember protected native screens and startup credential diagnostics (C-ATTN-06, C-API-78). */

import { settledCursorVisible } from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { type SignInScreen, signInScreenUnlessHidden } from "../readiness/sign-in-screen-seam.ts";

type ProtectedTarget = {
  held: boolean;
  readonly matches: (terminal: ElwoodTerminal, frame: TerminalSnapshot) => boolean;
};
const targets = new WeakMap<ElwoodTerminal["xterm"], ProtectedTarget>();

/** Forced-input protection and startup redaction may use distinct matchers (Codex). */
export function bindForcedTargetHold({
  blocksForce,
  redactsStartup,
  onStartupSignIn,
}: {
  readonly blocksForce: (frame: string, terminal: ElwoodTerminal) => boolean;
  readonly redactsStartup: SignInScreen;
  readonly onStartupSignIn: (() => void) | undefined;
}) {
  let startupSignIn = false;
  const matchesByFrame = new WeakMap<TerminalSnapshot, boolean>();
  const target: ProtectedTarget = {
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
    sawStartupSignIn: () => startupSignIn,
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
      if (
        watchingStartup &&
        !startupSignIn &&
        signInScreenUnlessHidden(redactsStartup, frame.text, terminal)
      ) {
        startupSignIn = true;
        onStartupSignIn?.();
      }
    },
  };
}

export const hasProtectedTargetHold = (terminal: ElwoodTerminal): boolean =>
  targets.get(terminal.xterm)?.held === true;

/** Verified composer evidence clears the hold even when a transcript quotes a protected-screen label. */
export function updateProtectedTargetHold(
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
  const protectedScreenHeld = updateProtectedTargetHold(
    terminal,
    frame,
    composerRecognized && !held,
  );
  const skipUnfamiliar =
    frame !== undefined &&
    !held &&
    !protectedScreenHeld &&
    terminal.xterm.modes.bracketedPasteMode &&
    settledCursorVisible(terminal.xterm);
  return { protectedScreenHeld, skipUnfamiliar };
}

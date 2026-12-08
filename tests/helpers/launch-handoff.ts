/**
 * The launch handoff step's pattern, generated from the step a launch writes (PRD §4.2,
 * C-PTY-10), so tests that read a launch command follow its form. It matches the step up to
 * the CLI's words, and its first group is the nonce.
 */
import { createLaunchHandoff } from "../../src/pty/launch-handoff.ts";

const placeholder = "0".repeat(32);

/** A launch's handoff step, anywhere in a command, up to the CLI's words. */
export const handoffStep = new RegExp(
  RegExp.escape(createLaunchHandoff(placeholder).exec("")).replace(placeholder, "([0-9a-f]{32})"),
);

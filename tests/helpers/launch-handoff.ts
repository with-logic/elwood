/**
 * The launch handoff step's pattern, generated from the step a launch writes (PRD §4.2,
 * C-PTY-10), so tests that read a launch command follow its form. It matches the step up to
 * the CLI's words, and its first group is the nonce.
 */
import { createLaunchHandoff } from "../../src/pty/launch-handoff.ts";

const placeholder = "0".repeat(32);
const [first, ...rest] = createLaunchHandoff(placeholder)
  .exec("")
  .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  .split(placeholder);

/** A launch's handoff step, anywhere in a command, up to the CLI's words. */
export const handoffStep = new RegExp(`${first}([0-9a-f]{32})${rest.join("\\1")}`);

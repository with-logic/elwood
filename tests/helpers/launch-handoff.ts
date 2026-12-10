/**
 * The launch handoff step's pattern, generated from the step a launch writes (PRD §4.2,
 * C-PTY-10), so tests that read a launch command follow its form. It matches the step up to
 * the CLI's words, with any salt, and its first group is the nonce. A fake PTY's launch can
 * also report credential values, as the launch shell does for its CLI's (`exportLaunchCredentials`).
 */
import { createHash } from "node:crypto";
import {
  createLaunchHandoff,
  type LaunchMarking,
  registeredLaunchMarking,
} from "../../src/pty/launch-handoff.ts";
import type { FakePty } from "./fake-pty.ts";

const nonce = "0".repeat(32);
const salt = "1".repeat(32);

/** A launch's handoff step, anywhere in a command, up to the CLI's words. */
export const handoffStep = new RegExp(
  RegExp.escape(createLaunchHandoff({ nonce, salt }).exec(""))
    .replace(nonce, "([0-9a-f]{32})")
    .replaceAll(nonce, "\\1")
    .replace(salt, "[0-9a-f]{32}"),
);

/** The record a launch writes of the credential value `value` (C-PTY-10). */
export function credentialRecord(marking: LaunchMarking, value: string): string {
  const digest = createHash("sha256")
    .update(marking.salt + value)
    .digest("hex");
  return `${marking.credentialHead}${Buffer.byteLength(value)};${digest}\u0007`;
}

/**
 * Make `pty`'s launch write a record of each of `values` before its marker, as a launch whose
 * CLI receives them in credential variables does (C-PTY-10). Call it before the CLI's first output.
 */
export function exportLaunchCredentials(pty: FakePty, values: readonly string[]): void {
  const marking = registeredLaunchMarking(pty);
  if (marking === undefined) throw new Error("the PTY is no session launch's");
  const records = values.map((value) => credentialRecord(marking, value));
  pty.pendingHandoffOutput = `${records.join("")}${marking.marker}`;
}

/**
 * The launch handoff step's pattern, generated from the step a launch writes (PRD §4.2,
 * C-PTY-10), so tests that read a launch command follow its form. It matches the step up to
 * the CLI's words, with any salt, and its first group is the nonce. A fake PTY's launch can
 * also report credential values, as the launch shell does for its CLI's
 * (`queueLaunchCredentialRecords`).
 */
import { createHash } from "node:crypto";
import { canonicalCodexHandoff } from "../../src/codex/executable.ts";
import { shellQuote } from "../../src/core/shell.ts";
import {
  createLaunchHandoff,
  type LaunchMarking,
  registeredLaunchMarking,
} from "../../src/pty/launch-handoff.ts";
import type { FakePty } from "./fake-pty.ts";

const nonce = "0".repeat(32);
const salt = "1".repeat(32);

/** A launch's handoff step, anywhere in a command, up to the CLI's words. */
const step = createLaunchHandoff({ nonce, salt });
const codexStep = step.exec("", canonicalCodexHandoff);
const codexSetup = shellQuote(canonicalCodexHandoff).slice(1, -1);
const [beforeSetup, afterSetup] = codexStep.split(codexSetup);
const pattern = `${RegExp.escape(beforeSetup!)}(?:${RegExp.escape(codexSetup)})?${RegExp.escape(afterSetup!)}`;
export const handoffStep = new RegExp(
  pattern.replace(nonce, "([0-9a-f]{32})").replaceAll(nonce, "\\1").replace(salt, "[0-9a-f]{32}"),
);

/** The record a launch writes of the credential value `value` (C-PTY-10). */
export function credentialRecord(marking: LaunchMarking, value: string): string {
  const digest = createHash("sha256")
    .update(marking.salt + value)
    .digest("hex");
  return `${marking.credentialHead}${Buffer.byteLength(value)};${digest}\u0007`;
}

/** The count record of a launch that meant to report `count` values (C-PTY-10). */
export function credentialCountRecord(marking: LaunchMarking, count: number): string {
  return `${marking.credentialHead}count;${count}\u0007`;
}

/**
 * Queue, for `pty`'s launch to write before its marker, a record of each of `values` and the
 * count of values it meant to report, as a launch whose CLI receives them in credential variables
 * does (C-PTY-10). A `count` above the records' is a launch whose hash failed. Call it before the
 * CLI's first output.
 */
export function queueLaunchCredentialRecords(
  pty: FakePty,
  values: readonly string[],
  count = values.length,
): void {
  const marking = registeredLaunchMarking(pty);
  if (marking === undefined) throw new Error("the PTY is no session launch's");
  const records = values.map((value) => credentialRecord(marking, value)).join("");
  pty.pendingHandoffOutput = `${records}${credentialCountRecord(marking, count)}${marking.marker}`;
}

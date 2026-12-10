/**
 * Runs the clean launch shell's credential step in a real shell on a terminal, for its tests
 * (PRD §4.2, C-PTY-10). It returns the value records and the count record the step writes, all
 * it wrote on its terminal, and the record a value should give.
 */
import { createHash } from "node:crypto";
import { credentialRecordStep } from "../../src/pty/credential-records.ts";
import { nodePtyFactory } from "../../src/pty/node.ts";
import { tempDir } from "./tmp.ts";

export const stepNonce = "0123456789abcdef0123456789abcdef";
export const stepSalt = "fedcba9876543210fedcba9876543210";
/** A shell, with the words that start it. */
export type ShellCommand = readonly [string, ...string[]];
/** A value record: the value's length in bytes and its salted digest. */
export type StepRecord = { readonly bytes: number; readonly digest: string };
/** What one run of the step wrote: its value records, its count if it wrote one, and all of it. */
export type StepRun = {
  readonly records: readonly StepRecord[];
  readonly count?: number;
  /** Everything the shell wrote on its terminal. */
  readonly output: string;
};

const head = `\u001b]7766;elwood-credential;${stepNonce};`;
const recordPattern = new RegExp(`${head}([0-9]+);([0-9a-f]{64})\u0007`, "g");
const countPattern = new RegExp(`${head}count;([0-9]+)\u0007`);
/** What the shell writes once the step is done, before it waits for a line on its terminal. */
const stepDone = "\u001b]7766;elwood-test-done\u0007";

/** The record a launch writes of `value`: its length in bytes and its salted digest. */
export const recordOf = (value: string): StepRecord => ({
  bytes: Buffer.byteLength(value),
  digest: createHash("sha256")
    .update(stepSalt + value)
    .digest("hex"),
});
export const byDigest = (a: StepRecord, b: StepRecord) => a.digest.localeCompare(b.digest);

/** How to run the step: its code, how long its reader stays paused, and its own directory. */
export type StepOptions = {
  readonly step?: string;
  readonly pausedMs?: number;
  /** The shell's working directory and `TMPDIR`; a fresh one when absent. */
  readonly directory?: string;
};

/**
 * What `step` writes on its terminal, run by `shell` with only `env`, a UTF-8 locale and
 * `TMPDIR`, its terminal's reader paused for `pausedMs` from the start, as Elwood's is while it
 * renders. The shell keeps its terminal open until the harness has read everything the step
 * wrote, as the CLI a launch starts does: on Linux, output still unread when the shell exits is
 * lost.
 */
export async function runCredentialStep(
  [shell, ...flags]: ShellCommand,
  env: Record<string, string>,
  options: StepOptions = {},
): Promise<StepRun> {
  const step = options.step ?? credentialRecordStep({ nonce: stepNonce, salt: stepSalt });
  const directory = options.directory ?? tempDir("elwood-records-");
  const pty = nodePtyFactory({
    command: shell,
    args: [
      ...flags,
      "-c",
      `${step}\nprintf '\\033]7766;elwood-test-done\\007' >/dev/tty\nread elwood_line </dev/tty`,
    ],
    cwd: directory,
    env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", TMPDIR: directory, ...env },
    size: { cols: 80, rows: 24 },
  });
  pty.flowControl?.pause();
  setTimeout(() => pty.flowControl?.resume(), options.pausedMs ?? 0);
  let output = "";
  pty.onData((data) => {
    output += data;
    if (output.endsWith(stepDone)) pty.write("\n");
  });
  await new Promise<void>((resolve) => pty.onExit(() => resolve()));
  const records = [...output.matchAll(recordPattern)].map(([, bytes, digest]) => ({
    bytes: Number(bytes),
    digest: digest ?? "",
  }));
  const count = countPattern.exec(output)?.[1];
  return count === undefined ? { records, output } : { records, count: Number(count), output };
}

/**
 * Runs one installed CLI binary for proofs that need that exact version, whatever the user's
 * `PATH` resolves to (PRD §12, C-E2E-28, C-E2E-41). The binary stays the user's own install;
 * a private directory holds the only link to it, and both Elwood's probes and the session's
 * login shell put that directory first on `PATH`, after the user's profile has run, so they
 * resolve the same binary (C-PTY-08).
 */

import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { nodePtyFactory } from "../../../src/pty/node.ts";
import { runProbe } from "../../../src/runtime/probe/index.ts";
import {
  resetRuntimeSeamsForTests,
  setCommandRunnerForTests,
  setPtyFactoryForTests,
} from "../../../src/runtime/seams.ts";
import { shellQuote } from "../../../src/runtime/shell.ts";
import { privateTempDir, removeOrReport } from "../../helpers/private-temp.ts";
import { prefixShellArgument } from "../prefix-shell-argument.ts";
import { markScratchOwner } from "../scratch-ownership/index.ts";
import type { OwnedScratchPrefix } from "../scratch-ownership/layout.ts";
import { secureScratchRoot } from "../scratch-ownership/private-root.ts";

type PinnedBinary = {
  /** The CLI's display name; its lowercase form is the command the link is named for. */
  readonly name: "Claude" | "Codex";
  /** The installed binary to link. */
  readonly binary: string;
  /** The private directory's scratch prefix, registered so the sweeper reclaims it. */
  readonly prefix: OwnedScratchPrefix;
  /** The user's CLI home, which the private directory must stay out of. */
  readonly userHome: string;
  /** What `userHome` is called in the error when the private directory would fall inside it. */
  readonly label: string;
  /** Extra `NAME=value` exports for every launch, such as turning off an updater. */
  readonly env?: readonly string[];
};

/**
 * Points Elwood's probes and PTY launches at `binary` until the returned restore runs, which
 * resets the seams and removes the private directory.
 */
export function pinInstalledBinary(pinned: PinnedBinary): () => void {
  const { name, binary, prefix, userHome, label, env = [] } = pinned;
  const bin = privateTempDir({ prefix, userHome, label, root: secureScratchRoot() });
  const description = `pinned ${name} directory`;
  try {
    markScratchOwner(bin);
    symlinkSync(binary, join(bin, name.toLowerCase()));
  } catch (error) {
    removeOrReport(bin, description);
    throw error;
  }
  const exports = [...env, `PATH=${shellQuote(bin)}:"$PATH"`].join(" ");
  const pin = (args: readonly string[]) => prefixShellArgument(args, `export ${exports}`);
  setCommandRunnerForTests((command, args, options) => runProbe(command, pin(args), options));
  setPtyFactoryForTests((options) => nodePtyFactory({ ...options, args: pin(options.args) }));
  return () => {
    resetRuntimeSeamsForTests();
    removeOrReport(bin, description);
  };
}

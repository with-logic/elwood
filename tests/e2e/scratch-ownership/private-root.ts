/** Keep e2e CLI login copies under a replace-resistant temp root (PRD §12, C-E2E-40). */

import { lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { currentFileOwner } from "../../../src/state/private-read.ts";

const groupOrOtherWrite = 0o022;
const sticky = 0o1000;

/** Return the canonical temp root only if untrusted users cannot replace its entries. */
export function secureScratchRoot(root = tmpdir()): string {
  const owner = currentFileOwner();
  const canonical = realpathSync(root);
  let cursor = canonical;
  for (;;) {
    const entry = lstatSync(cursor);
    const trustedOwner = owner !== undefined && (entry.uid === 0 || entry.uid === owner.uid);
    const stableEntries = (entry.mode & groupOrOtherWrite) === 0 || (entry.mode & sticky) !== 0;
    if (!(entry.isDirectory() && trustedOwner && stableEntries))
      throw new Error("TMPDIR has an ancestor where another user could replace e2e scratch");
    const parent = dirname(cursor);
    if (parent === cursor) return canonical;
    cursor = parent;
  }
}

export type ScratchDirectory = {
  readonly path: string;
  readonly dev: bigint;
  readonly ino: bigint;
};

/** Read the identity of an existing directory accessible only to this worker's user. */
export function privateScratchDirectory(path: string): ScratchDirectory {
  const entry = lstatSync(path, { bigint: true });
  const owner = currentFileOwner();
  if (
    !entry.isDirectory() ||
    owner === undefined ||
    entry.uid !== BigInt(owner.uid) ||
    (entry.mode & 0o077n) !== 0n
  )
    throw new Error("Could not verify the private e2e scratch directory");
  return { path, dev: entry.dev, ino: entry.ino };
}

/** Verify login seeding and registration still use the exact directory that was marked. */
export function verifyScratchDirectory(marked: ScratchDirectory): void {
  const current = privateScratchDirectory(marked.path);
  if (current.dev !== marked.dev || current.ino !== marked.ino)
    throw new Error("The private e2e scratch directory changed");
}

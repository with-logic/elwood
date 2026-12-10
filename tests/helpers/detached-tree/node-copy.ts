/**
 * Copies the running Node under another name, for the detached-tree proofs whose processes
 * macOS must name `codex` (PRD §5.3 and §9.4, C-LIFE-10).
 */

import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";

/** The running Node's real path. */
export const NODE = realpathSync(process.execPath);
/** Where a Node that links its own `libnode`, as Homebrew's does, looks for it: `../lib`. */
const NODE_LIB = join(dirname(NODE), "../lib");
// A file name, not the binary's linkage: a `libnode` there is the sign Node was built to load it.
const nodeLibHasLibnode =
  existsSync(NODE_LIB) && readdirSync(NODE_LIB).some((name) => name.startsWith("libnode"));

/**
 * Copies Node to `binary`, a clone where the file system allows one. When Node's `../lib` holds
 * a `libnode`, this also links `lib` beside the copy's folder to Node's, so `binary`'s folder must
 * be new: an existing `lib` there fails the link.
 */
export function copyNodeTo(binary: string): void {
  mkdirSync(dirname(binary), { recursive: true });
  copyFileSync(NODE, binary, constants.COPYFILE_FICLONE);
  if (nodeLibHasLibnode) symlinkSync(NODE_LIB, join(dirname(binary), "../lib"));
}

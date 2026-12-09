/**
 * A launch folder of a fixed path length, so Codex wraps its path the same way on every
 * machine's temp root (C-TRUST-02).
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";

/** A new folder in `root`, whose physical path `root` already is, `length` characters long. */
export function paddedFolder(root: string, length: number): string {
  const name = length - root.length - 1;
  if (name < 1) throw new Error(`${root} is too long for a ${length}-character launch folder`);
  const folder = join(root, "p".repeat(name));
  mkdirSync(folder);
  return folder;
}

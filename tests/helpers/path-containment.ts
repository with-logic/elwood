/** Compare fixture paths as whole segments (PRD §12). */

import { isAbsolute, relative, sep } from "node:path";

/** Match the directory itself and descendants. Pass every pathname spelling you want to compare. */
export function pathWithin(directory: string, candidate: string): boolean {
  const offset = relative(directory, candidate);
  return offset !== ".." && !offset.startsWith(`..${sep}`) && !isAbsolute(offset);
}

/** A scratch scan diagnostic whose message carries no process contents (PRD §12, C-E2E-40). */

import { writeSync } from "node:fs";

export class ScratchScanFailure extends Error {}

/** Report at most one diagnostic per sweep without including process data. */
export function warnOnce(): (error: unknown) => void {
  let warned = false;
  return (error) => {
    if (warned) return;
    warned = true;
    try {
      const detail = error instanceof ScratchScanFailure ? ` ${error.message}.` : "";
      writeSync(2, `Could not verify or reclaim abandoned e2e scratch.${detail}\n`);
    } catch {
      // stderr may already be closed. Incomplete scans still retain their directory.
    }
  };
}

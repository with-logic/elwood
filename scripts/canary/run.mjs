/** Own the private run root and supervise a cancellable PRD §12 canary batch. */
import { mkdtempSync, rmSync } from "node:fs";
import { superviseBatch } from "./supervise.mjs";

let root;
let safeToRemove = true;
try {
  // Keep both Elwood's hook socket and Claude's messaging socket within Darwin's path limit.
  root = mkdtempSync("/tmp/elwood-canary-");
  const result = await superviseBatch(root);
  process.exitCode = result.code;
  safeToRemove = result.safeToRemove;
} catch {
  process.stderr.write("Canary could not start or finish cleanup.\n");
  process.exitCode = 1;
} finally {
  if (root && safeToRemove) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      process.stderr.write("Could not remove the canary's temporary directory.\n");
      process.exitCode ||= 1;
    }
  }
}

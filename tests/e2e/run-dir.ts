/**
 * A private directory one e2e run shares between its `node --test` runner and the test-file
 * workers it starts (PRD §12). `--test-global-setup` loads this module in the runner, which
 * passes its `ELWOOD_E2E_RUN_DIR` to the workers. The owner removes it on normal exit.
 * After abrupt death, a later sweep can reclaim it once all worker handles close and
 * the directory has been quiet long enough.
 * A process started without one, such as a file run on its own, makes its own.
 */

import { constants, existsSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { join } from "node:path";
import { markScratchOwner, ownedScratchPrefixes } from "./scratch-ownership/index.ts";
import { secureScratchRoot } from "./scratch-ownership/private-root.ts";

const runDirKey = "ELWOOD_E2E_RUN_DIR";

function makeRunDir(): string {
  const dir = mkdtempSync(join(secureScratchRoot(), ownedScratchPrefixes.run));
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
  markScratchOwner(dir);
  process.env[runDirKey] = dir;
  return dir;
}

const inherited = process.env[runDirKey];

function holdInheritedRunDirOpen(dir: string): string {
  // The worker holds this directory open until process exit. If the runner dies first,
  // the recovery sweep can still see that a worker owns an open handle.
  openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY);
  return dir;
}

/** This run's shared directory: the runner's, else one this process made and removes. */
export const e2eRunDir =
  inherited && existsSync(inherited) ? holdInheritedRunDirOpen(inherited) : makeRunDir();

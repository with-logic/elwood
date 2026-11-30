/**
 * Shared Vitest preload (`setupFiles`): resets the runtime test seams — command
 * runner, PTY factory, platform, and probe timeout — after EVERY test, so a suite
 * that installs a fake can never leak it into a later test, even when it fails
 * before reaching its own reset.
 *
 * Every test starts with autoupdates refused until it sets an update coordinator of its
 * own: the update module is reset when it loads, and a re-import after `vi.resetModules()` gets
 * that same module; it is reset again after every test. The production coordinator's lease root
 * comes from the passwd database, not `HOME`, so the private `HOME` alone would not keep a test
 * out of the developer's real one. The preload never loads the update module itself: it loads
 * when a test file first imports it, after that file's own mocks, so a file that mocks
 * `node:os` or `node:fs/promises` still reaches the update lease with them.
 */

import { afterEach, vi } from "vitest";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";

/** The update module, once a test file has loaded it. */
const update = vi.hoisted(() => ({
  module: undefined as undefined | { resetAutoupdateForTests(): void },
}));

vi.mock("../../src/runtime/update/once.ts", async (importOriginal) => {
  const once = await importOriginal<typeof import("../../src/runtime/update/once.ts")>();
  once.resetAutoupdateForTests();
  update.module = once;
  return once;
});

afterEach(() => {
  resetRuntimeSeamsForTests();
  update.module?.resetAutoupdateForTests();
});

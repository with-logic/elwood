/**
 * Isolate the home of each Vitest test file (PRD §12). Keep the home until
 * environment teardown, which also runs when collection fails or every test
 * is skipped and the file's `afterAll` never runs.
 */

import { mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { builtinEnvironments, type Environment } from "vitest/runtime";
import { privateTempDir, testHomePrefix } from "./private-temp.ts";

// A fork can reuse its environment variables across isolated test files.
const userCodexHomeKey = "ELWOOD_TEST_USER_CODEX_HOME";

export default {
  name: "node",
  viteEnvironment: "ssr",
  async setup(global, options) {
    const nodeEnvironment = await builtinEnvironments.node.setup(global, options);
    let home: string | undefined;
    const teardown = async () => {
      try {
        if (home !== undefined) rmSync(home, { recursive: true, force: true });
      } finally {
        await nodeEnvironment.teardown(global);
      }
    };
    try {
      process.env[userCodexHomeKey] ??= process.env["CODEX_HOME"] ?? join(homedir(), ".codex");
      home = privateTempDir({ prefix: testHomePrefix, userHome: process.env[userCodexHomeKey] });
      const codexHome = join(home, ".codex");
      mkdirSync(codexHome);
      process.env["HOME"] = home;
      process.env["CODEX_HOME"] = codexHome;
    } catch (error) {
      // A cleanup failure must leave the original setup error visible.
      await teardown().catch(() => undefined);
      throw error;
    }
    return { teardown };
  },
} satisfies Environment;

/**
 * Isolate the home of each Vitest test file (PRD §12). Keep the home until
 * environment teardown, which also runs when collection fails or every test
 * is skipped and the file's `afterAll` never runs.
 */

import { mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { builtinEnvironments, type Environment } from "vitest/runtime";
import { privateTempDir } from "./private-temp.ts";

export default {
  name: "node",
  viteEnvironment: "ssr",
  async setup(global, options) {
    const nodeEnvironment = await builtinEnvironments.node.setup(global, options);
    const userCodexHome = process.env["CODEX_HOME"] ?? join(homedir(), ".codex");
    // Socket homes use the distinct "elwood-" prefix.
    const home = privateTempDir("elwood_test_home-", userCodexHome);
    const codexHome = join(home, ".codex");
    mkdirSync(codexHome);
    process.env["HOME"] = home;
    process.env["CODEX_HOME"] = codexHome;
    return {
      async teardown(global) {
        try {
          rmSync(home, { recursive: true, force: true });
        } finally {
          await nodeEnvironment.teardown(global);
        }
      },
    };
  },
} satisfies Environment;

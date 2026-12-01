/** Protect both agents' active and developer paths during any e2e scratch sweep (PRD §12). */
import { homedir } from "node:os";
import { join } from "node:path";
import { homeVariables } from "../../../src/runtime/home-guard/index.ts";

export function protectedCliPaths(): readonly string[] {
  const home = homedir();
  return [
    join(home, ".codex"),
    join(home, ".claude"),
    join(home, ".claude.json"),
    process.env["ELWOOD_E2E_USER_CODEX_HOME"],
    process.env["ELWOOD_E2E_USER_CLAUDE_CONFIG_DIR"],
    ...homeVariables.map((name) => process.env[name]),
  ].filter((path): path is string => Boolean(path));
}

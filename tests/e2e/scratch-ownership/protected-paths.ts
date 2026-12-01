/** Protect both agents' active and developer paths during any e2e scratch sweep (PRD §12). */
import { homedir } from "node:os";
import { join } from "node:path";

export function protectedCliPaths(): readonly string[] {
  const home = homedir();
  return [
    join(home, ".codex"),
    join(home, ".claude"),
    join(home, ".claude.json"),
    process.env["ELWOOD_E2E_USER_CODEX_HOME"],
    process.env["ELWOOD_E2E_USER_CLAUDE_CONFIG_DIR"],
    process.env["CODEX_HOME"],
    process.env["CLAUDE_CONFIG_DIR"],
    process.env["CLAUDE_CODE_TMPDIR"],
  ].filter((path): path is string => Boolean(path));
}

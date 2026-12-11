/** Limit Codex canary tool reads to runtime files and the test workspace (PRD §12). */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const profile = "elwood-canary";
// Each credential home is a sibling of the workspace. An allowlist covers the worker's
// home, the source login and parallel workers without enumerating their paths.
export const codexCanaryPermissions = `
default_permissions = "${profile}"

[shell_environment_policy]
inherit = "core"

[permissions.${profile}.filesystem]
":minimal" = "read"

[permissions.${profile}.filesystem.":workspace_roots"]
"." = "read"
".state" = "deny"

[permissions.${profile}.network]
enabled = false
`;

/** Check the installed sandbox using two inert files before the first model turn. */
export function verifyCodexCanaryPermissions({
  binary,
  cwd,
  cliHome,
}: {
  readonly binary: string;
  readonly cwd: string;
  readonly cliHome: string;
}): void {
  const privateMarker = join(cliHome, "canary-private-marker");
  writeFileSync(privateMarker, "private fixture\n", { mode: 0o600, flag: "wx" });
  const check = spawnSync(
    binary,
    [
      "sandbox",
      "--permission-profile",
      profile,
      "--cd",
      cwd,
      "--",
      "/bin/sh",
      "-c",
      'read -r value < AGENTS.md && ! (read -r value < "$1")',
      "check",
      privateMarker,
    ],
    {
      cwd,
      env: { PATH: process.env["PATH"], CODEX_HOME: cliHome },
      stdio: "ignore",
      timeout: 15_000,
    },
  );
  if (check.status !== 0) throw new Error("Could not verify the Codex canary filesystem policy");
}

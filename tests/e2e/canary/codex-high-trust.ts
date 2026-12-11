/** Verify a native high-trust launch without submitting a turn (C-E2E-16, C-E2E-57). */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RunningStage } from "../../../scripts/canary/stages.ts";
import { type CodexSessionApi, startCodex } from "../../../src/index.ts";
import { shellQuote } from "../../../src/runtime/shell.ts";
import { readSessionRecord } from "../../../src/state/store.ts";
import { codexLaunches, runCodexTest } from "../codex-test-end.ts";
import { makeProject, sandboxedCodexHome } from "../scratch.ts";
import { waitFor } from "../wait-for.ts";
import { offlineCodexConfig } from "./codex-offline-config.ts";
import { checkIdleComposer } from "./idle-composer.ts";

const catalog = fileURLToPath(
  new URL("../../fixtures/codex-loopback-models.json", import.meta.url),
);
// The native composer only needs the catalog. No provider or credentials are needed.
const config = `model_catalog_json = ${JSON.stringify(catalog)}
model = "gpt-6-astra"
${offlineCodexConfig}`;

export async function verifyCodexHighTrustStartup(
  mark: (stage: RunningStage) => void,
): Promise<void> {
  const project = makeProject("codex");
  const zdotdir = join(project.cwd, "snapshot-profile");
  const marker = join(zdotdir, "detached-snapshot");
  mkdirSync(zdotdir);
  // Codex explicitly sources .zshrc in its noninteractive snapshot shell. Record only
  // the shape the shutdown walk must handle, using ps on that shell's own PID.
  writeFileSync(
    join(zdotdir, ".zshrc"),
    [
      "if [[ ! -o interactive ]]; then",
      '  pgid=$(/bin/ps -o pgid= -p "$$")',
      `  if (( pgid == $$ && PPID > 1 )); then : > ${shellQuote(marker)}; fi`,
      "fi",
      "",
    ].join("\n"),
  );
  const sandbox = sandboxedCodexHome(project, config, { login: false });
  const launches = codexLaunches();
  let session: CodexSessionApi | undefined;
  await runCodexTest({ sessions: () => [session], sandbox, launches }, async () => {
    session = await launches.track(
      startCodex({
        cwd: project.cwd,
        stateDir: project.stateDir,
        env: { ZDOTDIR: zdotdir },
        highTrust: true,
        autotrust: true,
      }),
    );
    await session.waitForStatus((status) => status === "ready", 45_000);
    const launch = readSessionRecord(project.stateDir, session.elwoodSessionId).codex.launch;
    if (launch?.sandbox !== "danger-full-access" || launch.approvalPolicy !== "never")
      throw new Error("Codex did not persist the high-trust launch settings");
    await checkIdleComposer("codex", session, mark);
    mark("decision smoke: Codex detached shell snapshot");
    await waitFor(() => existsSync(marker), "noninteractive snapshot in its own group", 30_000);
  });
}

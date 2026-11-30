/**
 * A real Codex picker marks the selected file profile's default independently of the
 * session's explicit model. Uses a private catalog and submits no turns (C-API-23).
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { compareVersions, parseVersion } from "../../src/core/versions.ts";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import { runProbe } from "../../src/runtime/probe/index.ts";
import { probeShellCommand, userShell } from "../../src/runtime/shell.ts";
import { defaultIds } from "./codex-default.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import { makeProject, sandboxedCodexHome, skipIf, skipNow, skipReason } from "./helpers.ts";

const rootModel = "gpt-6-astra";
const profileModel = "gpt-6-luna";
const currentModel = "gpt-6-sol";
// This test uses the private catalog on Codex 0.171 and later. The version boundary for
// selecting a profile file is covered separately in the fake-launch conformance test.
const testedCodexVersion = "0.171.0";

test("C-API-23 real Codex reads the model default from a selected profile file", {
  skip: skipIf(skipReason("codex")),
  timeout: 150_000,
}, async (t) => {
  const project = makeProject("codex");
  execFileSync("git", ["init", "-q", project.cwd]);
  const catalogPath = join(project.cwd, "models.json");
  const {
    models: [template],
  } = JSON.parse(
    readFileSync(new URL("../fixtures/codex-loopback-models.json", import.meta.url), "utf8"),
  ) as { readonly models: readonly [object] };
  const models = [
    { slug: rootModel, display_name: "GPT-6-Astra" },
    { slug: profileModel, display_name: "GPT-6-Luna" },
    { slug: currentModel, display_name: "GPT-6-Sol" },
  ].map((model, priority) => ({ ...template, ...model, priority }));
  writeFileSync(catalogPath, JSON.stringify({ models }));
  const sandbox = sandboxedCodexHome(
    project,
    `model_catalog_json = ${JSON.stringify(catalogPath)}
model = "${rootModel}"
model_provider = "fixture"
check_for_update_on_startup = false
[model_providers.fixture]
name = "Private picker fixture"
base_url = "http://127.0.0.1:1/v1"
wire_api = "responses"
requires_openai_auth = false
[projects.${JSON.stringify(project.cwd)}]
trust_level = "trusted"
[tui]
screen_reader_detection_done = true
`,
    { login: false },
  );
  const launches = codexLaunches();
  let session: CodexSessionApi | undefined;
  await runCodexTest({ sessions: () => [session], sandbox, launches }, async () => {
    const observed = await runProbe(userShell(), probeShellCommand("codex --version", "codex"), {
      cwd: project.cwd,
    });
    assert.equal(observed.status, 0, "Codex version probe succeeds");
    const version = parseVersion(observed.stdout);
    assert.ok(version, "Codex reports its native CLI version");
    if (compareVersions(version, testedCodexVersion) < 0) {
      skipNow(t, `the private model picker fixture requires Codex ${testedCodexVersion} or newer`);
      return;
    }
    writeFileSync(join(sandbox.home, "fast.config.toml"), `model = "${profileModel}"\n`);
    session = await launches.track(
      startCodex({
        cwd: project.cwd,
        stateDir: project.stateDir,
        profile: "fast",
        model: currentModel,
        reasoningEffort: "medium",
        sandbox: "read-only",
        approvalPolicy: "never",
        autotrust: true,
        initialSize: { cols: 120, rows: 30 },
      }),
    );
    await session.waitForStatus((status) => status === "ready", 60_000);
    const listed = await session.listModels();
    assert.equal(listed.find((option) => option.isCurrent)?.id, currentModel);
    assert.deepEqual(defaultIds(listed), [profileModel]);
  });
});

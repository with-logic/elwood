/**
 * A real Codex picker marks the selected file profile's default independently of the
 * session's explicit model. Uses a private catalog and submits no turns (C-API-23).
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { compareVersions, parseVersion } from "../../src/core/versions.ts";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import { runProbe } from "../../src/runtime/probe/index.ts";
import { probeShellCommand, userShell } from "../../src/runtime/shell.ts";
import { defaultIds } from "./codex-default.ts";
import { loopbackCodexProvider, loopbackPickerCatalog } from "./codex-loopback-provider.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import { skipIf, skipNow, skipReason } from "./helpers.ts";

const rootModel = "gpt-6-astra";
const profileModel = "gpt-6-luna";
const currentModel = "gpt-6-sol";
// This test uses the private catalog on Codex 0.171 and later. The version boundary for
// selecting a profile file is covered separately in the fake-launch conformance test.
const minimumPrivateCatalogCodexVersion = "0.171.0";

test("C-API-23 real Codex reads the model default from a selected profile file", {
  skip: skipIf(skipReason("codex")),
  timeout: 150_000,
}, async (t) => {
  const catalog = loopbackPickerCatalog([
    { slug: rootModel, display_name: "GPT-6-Astra", description: "Root model" },
    { slug: profileModel, display_name: "GPT-6-Luna", description: "Profile model" },
    { slug: currentModel, display_name: "GPT-6-Sol", description: "Launched model" },
  ]);
  const { project, sandbox } = await loopbackCodexProvider(
    t,
    (_request, response) => response.writeHead(501).end(),
    { catalog, login: false },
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
    if (compareVersions(version, minimumPrivateCatalogCodexVersion) < 0) {
      skipNow(
        t,
        `the private model picker fixture requires Codex ${minimumPrivateCatalogCodexVersion} or newer`,
      );
      return;
    }
    const escapedModel = profileModel.replace("-", String.raw`\u002D`);
    const modelKey = String.raw`"m\u006fdel"`;
    writeFileSync(join(sandbox.home, "fast.config.toml"), `${modelKey} = "${escapedModel}"\n`);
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

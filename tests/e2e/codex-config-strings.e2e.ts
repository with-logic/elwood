/**
 * Real Codex with multiline strings in its config.toml: Elwood reads the configured default
 * model and restores it after a `setModel` the way Codex 0.172 reads that file. Implements
 * PRD §5.3 `isDefault` and `setModel` restore, C-API-23 and C-CODEX-14.
 *
 * The launch config sets the model through an escaped key and a continued basic string.
 * Above them, multiline instructions hold a Markdown link beginning with `[`. That line
 * is inside the string value, so the model is still a root key.
 */

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import type { CodexSessionApi, ElwoodWarningEvent } from "../../src/index.ts";
import { defaultIds } from "./codex-default.ts";
import { loopbackCodexProvider, loopbackPickerCatalog } from "./codex-loopback-provider.ts";
import { startReadyCodex } from "./codex-ready.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import { skipIf, skipReason } from "./helpers.ts";

const catalog = loopbackPickerCatalog([
  { slug: "gpt-6-astra", display_name: "GPT-6-Astra", description: "Initial model" },
  { slug: "gpt-6-luna", display_name: "GPT-6-Luna", description: "Configured default" },
  { slug: "gpt-6-sol", display_name: "GPT-6-Sol", description: "Switch target" },
]);

/** Installs multiline instructions and a continued model ID before Codex starts. */
function withStringDefaults(configPath: string): string {
  const previous = readFileSync(configPath, "utf8");
  const config = previous.replace(
    /^model = "gpt-6-astra"$/m,
    [
      "developer_instructions = '''",
      "[The setup guide](https://example.com/setup) comes first.",
      "'''",
      '"m\\u006fdel" = """gpt\\u002D6-\\',
      '  luna"""',
    ].join("\n"),
  );
  if (config === previous) throw new Error("Could not replace the starting model in the fixture.");
  writeFileSync(configPath, config);
  return config;
}

test("C-API-23 C-CODEX-14 real Codex reads and restores an escaped model among multiline strings", {
  skip: skipIf(skipReason("codex")),
  timeout: 150_000,
}, async (t) => {
  const { project, sandbox } = await loopbackCodexProvider(
    t,
    (_request, response) => {
      response.writeHead(404).end();
    },
    { catalog, login: false },
  );
  const launches = codexLaunches();
  const started: CodexSessionApi[] = [];
  await runCodexTest({ sessions: () => started, sandbox, launches }, async () => {
    const config = withStringDefaults(sandbox.configPath);
    const session = await startReadyCodex(project, {
      launches,
      onStarted: (launched) => started.push(launched),
    });
    const warnings: ElwoodWarningEvent[] = [];
    session.on("warning", (warning) => warnings.push(warning));
    const listed = await session.listModels();
    assert.equal(
      listed.find((model) => model.isCurrent)?.id,
      "gpt-6-luna",
      "Codex launched on the escaped model",
    );
    assert.deepEqual(defaultIds(listed), ["gpt-6-luna"]);
    await session.setModel("gpt-6-sol");
    const after = await session.listModels();
    assert.equal(
      after.find((model) => model.isCurrent)?.id,
      "gpt-6-sol",
      "session keeps the switch",
    );
    assert.deepEqual(
      warnings.map(({ code }) => code),
      [],
      "the restore reports nothing",
    );
    assert.equal(readFileSync(sandbox.configPath, "utf8"), config, "setModel restored the file");
    assert.deepEqual(defaultIds(after), ["gpt-6-luna"], "the configured default is unchanged");
  });
});

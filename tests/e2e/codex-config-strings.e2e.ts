/**
 * Real Codex with multiline strings in its config.toml: Elwood reads the configured default
 * model and restores it after a `setModel` the way Codex 0.172 reads that file. Implements
 * PRD §5.3 `isDefault` and `setModel` restore, C-API-23 and C-CODEX-14.
 *
 * The config sets the default model in a triple-quoted string, after instructions whose
 * multiline string holds a Markdown link line that opens with `[`. That line is text, not a
 * table header, so the model is still a root key.
 */

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import type { CodexSessionApi, ElwoodWarningEvent } from "../../src/index.ts";
import { defaultIds, drawnCodexDefault } from "./codex-default.ts";
import { nativeCodexTarget } from "./codex-picker-oracle.ts";
import { startReadyCodex } from "./codex-ready.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import {
  codexAuthMissing,
  makeProject,
  sandboxedCodexHome,
  skipIf,
  skipReason,
} from "./helpers.ts";

// Launch, readiness, three picker listings and one switch.
const testTimeoutMs = 150_000;

/** Instructions and a default model in multiline-string forms, ahead of Codex's own config. */
function withStringDefaults(configPath: string, modelId: string): string {
  const config = [
    "developer_instructions = '''",
    "[The setup guide](https://example.com/setup) comes first.",
    "'''",
    `model = '''${modelId}'''`,
    readFileSync(configPath, "utf8"),
  ].join("\n");
  writeFileSync(configPath, config);
  return config;
}

test("C-API-23 C-CODEX-14 real Codex reads and restores a default model set among multiline strings", {
  skip: skipIf(skipReason("codex"), codexAuthMissing()),
  timeout: testTimeoutMs,
}, async () => {
  const project = makeProject("codex");
  const sandbox = sandboxedCodexHome(project, 'model_reasoning_effort = "medium"\n');
  const launches = codexLaunches();
  const started: CodexSessionApi[] = [];
  await runCodexTest({ sessions: () => started, sandbox, launches }, async () => {
    const session = await startReadyCodex(project, {
      launches,
      onStarted: (launched) => started.push(launched),
    });
    const warnings: ElwoodWarningEvent[] = [];
    session.on("warning", (warning) => warnings.push(warning));
    const models = await session.listModels();
    const target = await nativeCodexTarget(session, models);
    // The config names no model yet, so a default here is one Codex drew (none on 0.164).
    const drawn = drawnCodexDefault(models);
    const configured = models.find(
      (model) => !model.isCurrent && model.id !== drawn && model.id !== target.id,
    );
    assert.ok(configured?.id, "a different configured default is listed");
    const config = withStringDefaults(sandbox.configPath, configured.id);
    // A marker Codex draws outranks the config, so only the markerless layout (0.164 and
    // later) proves the triple-quoted read here; the restore below is proven either way.
    assert.deepEqual(defaultIds(await session.listModels()), [drawn ?? configured.id]);
    await session.setModel(target.id);
    const after = await session.listModels();
    assert.equal(after.find((model) => model.isCurrent)?.id, target.id, "session keeps the switch");
    assert.deepEqual(
      warnings.map(({ code }) => code),
      [],
      "the restore reports nothing",
    );
    assert.equal(readFileSync(sandbox.configPath, "utf8"), config, "setModel restored the file");
    assert.deepEqual(defaultIds(after), [drawn ?? configured.id], "the default is unchanged");
  });
});

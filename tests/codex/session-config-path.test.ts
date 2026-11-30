/**
 * A Codex model listing reads the selected profile or its base config at the launch's
 * reported CODEX_HOME. A model switch restores the launch's config.toml and names that
 * file in restore warnings. Covers PRD §5.3, C-API-23 and C-CODEX-14.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { startCodex } from "../../src/index.ts";
import { setCommandRunnerForTests } from "../../src/runtime/seams.ts";
import { useCodexHome } from "../helpers/codex-home.ts";
import { asScreen, codexPickerCurrentMarkerOnly } from "../helpers/model-pickers.ts";
import { becomeReady, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import {
  driveSetModel,
  driveUntilConfigWritten,
  restoreCodexHome,
  sandboxCodexHome,
  until,
  userConfig,
} from "./session-models-helpers.ts";

afterEach(() => {
  resetFakes();
  restoreCodexHome();
});

const laterConfigText = 'model = "gpt-5.4"\n\n[hooks]\n';

test("C-API-23 profiles reuse a successful version probe that was too large for the cache", async () => {
  installFakes();
  let versions = 0;
  setCommandRunnerForTests((_command, args) => {
    if (!args.join(" ").includes("--version")) return { status: 0, stdout: "codex", stderr: "" };
    versions += 1;
    return versions === 1
      ? { status: 0, stdout: "codex-cli 0.172.0\n", stderr: " ".repeat(65_537) }
      : { status: 17, stdout: "", stderr: "second probe failed" };
  });
  const session = await startCodex({ cwd: tempDir(), profile: "fast" });
  try {
    expect(versions).toBe(1);
  } finally {
    await session.stop();
  }
});

/** Launches under `<cwd>/codex-home` (configured `gpt-5.5`), then repoints `CODEX_HOME`. */
async function startThenRepoint(
  options: { readonly profile?: string; readonly version?: string } = {},
) {
  const cwd = tempDir();
  const launchConfig = sandboxCodexHome(cwd);
  const { profile, version } = options;
  if (profile !== undefined)
    writeFileSync(join(dirname(launchConfig), "fast.config.toml"), 'model = "gpt-5.4"\n');
  if (version === "0.133.0" || version === "unparseable") {
    writeFileSync(
      launchConfig,
      'model = "gpt-5.5"\nprofile = "fast"\n\n[profiles.fast]\nmodel = "gpt-5.3-codex-spark"\n',
    );
  }
  installFakes(version === undefined ? {} : { version });
  const session = await startCodex({ cwd, ...(profile === undefined ? {} : { profile }) });
  const warnings: unknown[] = [];
  session.on("warning", (event) => warnings.push(event));
  await becomeReady(session.elwoodSessionId, cwd);
  await until(() => session.status === "ready", { label: "codex ready" });
  mkdirSync(join(cwd, "later-home"));
  const laterConfig = useCodexHome(join(cwd, "later-home"));
  writeFileSync(laterConfig, laterConfigText);
  if (profile === "fast")
    writeFileSync(join(dirname(laterConfig), "fast.config.toml"), 'model = "gpt-5.4-mini"\n');
  return { session, launchConfig, laterConfig, warnings };
}

test.each([
  [undefined, undefined, "gpt-5.5"],
  ["fast", "0.172.0", "gpt-5.4"],
  ["fast", "0.134.0", "gpt-5.4"],
  ["fast", "0.133.0", "gpt-5.3-codex-spark"],
  ["fast", "unparseable", "gpt-5.3-codex-spark"],
  ["missing", "0.172.0", "gpt-5.5"],
])("C-API-23 listModels reads the launch config for profile %s on version %s", async (profile, version, defaultId) => {
  const { session } = await startThenRepoint({
    ...(profile === undefined ? {} : { profile }),
    ...(version === undefined ? {} : { version }),
  });
  const listing = session.listModels({ timeoutMs: 30_000 });
  await expect.poll(() => ptys[0]!.writes.join("").includes("/model\r")).toBe(true);
  ptys[0]!.emitData(asScreen(codexPickerCurrentMarkerOnly));
  await expect.poll(() => ptys[0]!.writes.includes("\u001b")).toBe(true);
  ptys[0]!.emitData(asScreen("› "));
  const models = await listing;
  expect(models.filter((option) => option.isDefault).map((option) => option.id)).toEqual([
    defaultId,
  ]);
  expect(models.filter((option) => option.isCurrent).map((option) => option.id)).toEqual([
    "gpt-5.5",
  ]);
});

test("C-CODEX-14 setModel restores the config fixed at launch, not the current env's", async () => {
  const { session, launchConfig, laterConfig } = await startThenRepoint();
  const setting = session.setModel("gpt-5.4", { timeoutMs: 30_000 });
  await driveSetModel(launchConfig, userConfig.replace('"gpt-5.5"', '"gpt-5.4"'));
  await setting;
  expect(readFileSync(launchConfig, "utf8")).toBe(userConfig);
  expect(readFileSync(laterConfig, "utf8")).toBe(laterConfigText);
});

test("C-CODEX-14 a skipped restore's warning names the config fixed at launch", async () => {
  const { session, launchConfig, laterConfig, warnings } = await startThenRepoint();
  const setting = session.setModel("gpt-5.4", { timeoutMs: 30_000 });
  // Codex's write lands beside a concurrent edit, so the compare-and-swap skips.
  const concurrent = 'model = "gpt-5.4"\nextra = true\n\n[hooks]\n';
  await driveSetModel(launchConfig, concurrent);
  await setting;
  expect(readFileSync(launchConfig, "utf8")).toBe(concurrent);
  expect(readFileSync(laterConfig, "utf8")).toBe(laterConfigText);
  expect(warnings).toMatchObject([{ code: "codex_default_model_persisted", raw: launchConfig }]);
});

test("C-CODEX-14 a failed restore's warning names the config fixed at launch", async () => {
  const { session, launchConfig, warnings } = await startThenRepoint();
  const setting = session.setModel("gpt-5.4", { timeoutMs: 1_000 });
  await driveUntilConfigWritten(launchConfig, userConfig.replace('"gpt-5.5"', '"gpt-5.4"'));
  rmSync(launchConfig);
  mkdirSync(launchConfig); // the restore's read now throws EISDIR
  await expect(setting).rejects.toMatchObject({ code: "model_automation_failed" });
  expect(warnings).toMatchObject([
    { code: "codex_default_model_persisted", raw: `${launchConfig} (EISDIR)` },
  ]);
});

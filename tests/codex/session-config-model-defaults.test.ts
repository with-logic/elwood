/** Public Codex picker listings and switches against real, temporary config files (PRD §5.3). */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, test } from "vitest";
import { type CodexSessionApi, type StartCodexOptions, startCodex } from "../../src/index.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import {
  asScreen,
  codexPickerCurrentMarkerOnly,
  codexPickerSplitMarkers,
} from "../helpers/model-pickers.ts";
import { installFakes, ptys, settleMs, tempDir } from "./helpers.ts";
import {
  becomeReadyFor,
  cleanupModelSessions,
  collectWarnings,
  driveSetModel,
  driveUntilConfigWritten,
  sandboxCodexHome,
  switchedConfig,
  trackModelSession,
  until,
  userConfig,
} from "./session-models-helpers.ts";

afterEach(cleanupModelSessions);

async function start(options: StartCodexOptions, model = "gpt-5.5", boot?: string) {
  const session = trackModelSession(await startCodex(options));
  const ptyIndex = ptys.length - 1;
  if (boot) ptys[ptyIndex]!.emitData(asScreen(boot));
  await becomeReadyFor(session.elwoodSessionId, options.cwd, ptyIndex, model);
  await until(() => session.status === "ready", { label: "Codex readiness" });
  return session;
}

/** Replay a single listing, waiting for this opening and this Escape even after earlier listings. */
async function listMarkers(session: CodexSessionApi, frame: string, index = 0) {
  const pty = ptys[index]!;
  const from = pty.writes.length;
  const listing = session.listModels();
  await until(() => pty.writes.slice(from).join("").includes("/model\r"));
  pty.emitData(asScreen(frame));
  await until(() => pty.writes.slice(from).includes("\u001b"));
  pty.emitData(asScreen("› "));
  const options = await listing;
  return {
    current: options.filter((row) => row.isCurrent).map((row) => row.id),
    defaults: options.filter((row) => row.isDefault).map((row) => row.id),
  };
}

test.each([
  {
    layout: "current marker only",
    frame: codexPickerCurrentMarkerOnly,
    model: "gpt-5.5",
    defaultsBefore: [],
    defaultsAfter: ["gpt-5.4-mini"],
  },
  {
    layout: "native default",
    frame: codexPickerSplitMarkers,
    model: "gpt-5.4",
    defaultsBefore: ["gpt-5.5"],
    defaultsAfter: ["gpt-5.5"],
  },
])("C-API-23 an edit between listings preserves the current model with $layout", async ({
  frame,
  model,
  defaultsBefore,
  defaultsAfter,
}) => {
  const cwd = tempDir();
  const config = sandboxCodexHome(cwd);
  const initial = 'model_reasoning_effort = "medium"\n';
  writeFileSync(config, initial);
  installFakes();
  const session = await start({ cwd }, model);
  expect(await listMarkers(session, frame)).toEqual({ current: [model], defaults: defaultsBefore });
  writeFileSync(config, `model = "gpt-5.4-mini"\n${initial}`);
  expect(await listMarkers(session, frame)).toEqual({
    current: [model],
    defaults: defaultsAfter,
  });
});

test("C-API-23 a file profile supplies the default independently of the launch model and root config", async () => {
  const cwd = tempDir();
  const config = sandboxCodexHome(cwd);
  writeFileSync(config, 'model = "gpt-6-astra"\n');
  writeFileSync(join(dirname(config), "fast.config.toml"), '"m\\u006fdel" = "gpt\\u002D6-luna"\n');
  installFakes({ version: "0.172.0" });
  const boot = capturedFrame("codex-0.172.0/boot/effort-low").replace(
    "GPT-6-Luna low",
    "GPT-6.1-Sol medium",
  );
  const session = await start(
    {
      cwd,
      model: "gpt-6.1-sol",
      reasoningEffort: "medium",
      profile: "fast",
      initialSize: { cols: 140, rows: 45 },
    },
    "gpt-6.1-sol",
    boot,
  );
  const picker = capturedFrame("codex-0.164.0/model-picker/picker");
  expect(await listMarkers(session, picker)).toEqual({
    current: ["gpt-6.1-sol"],
    defaults: ["gpt-6-luna"],
  });
});

test("C-API-23 C-CODEX-14 switching restores an escaped, continued root model after multiline instructions", async () => {
  const cwd = tempDir();
  const config = sandboxCodexHome(cwd);
  const instructions = [
    "developer_instructions = '''",
    "[The setup guide](https://example.com/setup) comes first.",
    "'''",
  ].join("\n");
  const initial = [instructions, '"m\\u006fdel" = """gpt\\u002D5.\\', '  5"""', ""].join("\n");
  writeFileSync(config, initial);
  installFakes();
  const session = await start({ cwd });
  const warnings = collectWarnings(session);
  expect(await listMarkers(session, codexPickerCurrentMarkerOnly)).toEqual({
    current: ["gpt-5.5"],
    defaults: ["gpt-5.5"],
  });
  ptys[0]!.writes.length = 0;
  const setting = session.setModel("gpt-5.4");
  await driveSetModel(
    config,
    `${instructions}\nmodel = "gpt-5.4"\nmodel_reasoning_effort = "medium"\n`,
  );
  await setting;
  expect(readFileSync(config, "utf8")).toBe(initial);
  const markerless = codexPickerSplitMarkers.replace(" (default)", "");
  expect(await listMarkers(session, markerless)).toEqual({
    current: ["gpt-5.4"],
    defaults: ["gpt-5.5"],
  });
  expect(warnings).toEqual([]);
});

test("C-CODEX-14 two projects switching concurrently restore the shared default and retain both session selections", async () => {
  const config = sandboxCodexHome(tempDir());
  installFakes();
  const a = await start({ cwd: tempDir() });
  const b = await start({ cwd: tempDir() });
  const warningsA = collectWarnings(a);
  const warningsB = collectWarnings(b);
  const settingA = a.setModel("gpt-5.4");
  await driveUntilConfigWritten(config, switchedConfig, 0);
  expect(readFileSync(config, "utf8")).toBe(switchedConfig);
  const settingB = b.setModel("gpt-5.4");
  await delay(settleMs);
  expect(ptys[1]!.writes).not.toContain("/model");
  ptys[0]!.emitData(asScreen("• Model changed to gpt-5.4 medium\n› "));
  await settingA;
  expect(readFileSync(config, "utf8")).toBe(userConfig);
  await driveSetModel(config, switchedConfig, 1);
  await settingB;
  const switchedMarkers = { current: ["gpt-5.4"], defaults: ["gpt-5.5"] };
  expect(await listMarkers(a, codexPickerSplitMarkers, 0)).toEqual(switchedMarkers);
  expect(await listMarkers(b, codexPickerSplitMarkers, 1)).toEqual(switchedMarkers);
  expect(readFileSync(config, "utf8")).toBe(userConfig);
  expect(warningsA).toEqual([]);
  expect(warningsB).toEqual([]);
});

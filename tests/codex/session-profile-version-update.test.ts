/**
 * A Codex model listing uses the running CLI's profile format even when a concurrent
 * update replaced a previously probed executable (PRD §5.3, C-API-23).
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { preflightCodex } from "../../src/codex/preflight.ts";
import { startCodex } from "../../src/index.ts";
import { setCommandRunnerForTests } from "../../src/runtime/seams.ts";
import {
  resetAutoupdateForTests,
  setUpdateCoordinatorForTests,
} from "../../src/runtime/update/once.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { asScreen, codexPickerCurrentMarkerOnly } from "../helpers/model-pickers.ts";
import { becomeReady, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { restoreCodexHome, sandboxCodexHome, until } from "./session-models-helpers.ts";

afterEach(() => {
  resetFakes();
  resetAutoupdateForTests();
  restoreCodexHome();
});

test.each([
  {
    label: "an upgrade",
    probed: "0.133.0",
    current: "0.172.0",
    hostPaint: false,
    defaultModel: "gpt-5.4",
  },
  {
    label: "a replacement with an older version",
    probed: "0.172.0",
    current: "0.133.0",
    hostPaint: false,
    defaultModel: "gpt-5.5",
  },
  {
    label: "host-rendered text",
    probed: "0.133.0",
    current: "0.172.0",
    hostPaint: true,
    defaultModel: "gpt-5.5",
  },
])("C-API-23 uses the native launch version across $label", async ({
  probed,
  current,
  hostPaint,
  defaultModel,
}) => {
  const cwd = tempDir();
  const config = sandboxCodexHome(cwd);
  writeFileSync(join(dirname(config), "fast.config.toml"), 'model = "gpt-5.4"\n');
  installFakes();
  setUpdateCoordinatorForTests((_adapter, update) => update());
  let installedVersion = probed;
  const helpStarted = Promise.withResolvers<void>();
  const helpFinished = Promise.withResolvers<void>();
  setCommandRunnerForTests(async (_command, args) => {
    const command = args.join(" ");
    if (command.includes("codex update")) installedVersion = current;
    if (command.includes("--help")) {
      helpStarted.resolve();
      await helpFinished.promise;
    }
    return { status: 0, stdout: `codex-cli ${installedVersion}\n`, stderr: "" };
  });

  const starting = startCodex({ cwd, profile: "fast" });
  // A rejected start also ends the wait so an earlier test failure remains diagnosable.
  try {
    await Promise.race([starting, helpStarted.promise]);
    expect(installedVersion).toBe(probed);
    expect(ptys).toHaveLength(0);
    await preflightCodex(false, true, { cwd: tempDir() });
  } finally {
    helpFinished.resolve();
  }

  const session = await starting;
  try {
    const startup = capturedFrame("codex-0.172.0/update/start-boot-partial")
      .replace("v0.172.0", `v${current}`)
      .trimEnd();
    if (hostPaint) {
      await session.terminal.writeOutput(asScreen(startup));
      // Native control-only output leaves the host-written cells in the viewport.
      ptys[0]!.emitData("\u001b[?25h");
    } else {
      ptys[0]!.emitData(asScreen(startup));
    }
    await until(() => session.terminal.snapshot().text.includes(`OpenAI Codex (v${current})`), {
      label: "startup banner",
    });
    await becomeReady(session.elwoodSessionId, cwd);
    const listing = session.listModels({ timeoutMs: 5_000 });
    await expect.poll(() => ptys[0]!.writes.join("").includes("/model\r")).toBe(true);
    ptys[0]!.emitData(asScreen(codexPickerCurrentMarkerOnly));
    await expect.poll(() => ptys[0]!.writes.includes("\u001b")).toBe(true);
    ptys[0]!.emitData(asScreen("› "));
    expect((await listing).find((option) => option.isDefault)?.id).toBe(defaultModel);
  } finally {
    await session.stop();
  }
});

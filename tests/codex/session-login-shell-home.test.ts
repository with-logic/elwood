/** Real login shells select each public session's model config by terminal, launch id and physical cwd (C-CODEX-24, C-E2E-24). */
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { shellQuote } from "../../src/core/shell.ts";
import { advanceUntil } from "../helpers/advance-until.ts";
import { codexPickerCurrentMarkerOnly, codexPickerSplitMarkers } from "../helpers/model-pickers.ts";
import { ptys, tempDir } from "./helpers.ts";
import { sessionsUnderProfile } from "./login-shell-home-fixture.ts";
import {
  cleanupModelSessions,
  driveSetModel,
  listMarkers,
  sandboxCodexHome,
  switchedConfig,
} from "./session-models-helpers.ts";

afterEach(cleanupModelSessions);

/** Only the profile and stand-in need real time. Drive the simulated picker from its own clock. */
async function replayPicker<T>(run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  try {
    let settled = false;
    const operation = run().finally(() => {
      settled = true;
    });
    const [result] = await Promise.all([
      operation,
      advanceUntil(() => settled, { timeoutMs: 10_000 }),
    ]);
    return result;
  } finally {
    vi.useRealTimers();
  }
}

function writeCodexConfigFile(home: string, model: string) {
  mkdirSync(home, { recursive: true });
  const path = join(home, "config.toml");
  writeFileSync(path, `model = "${model}"\nmodel_reasoning_effort = "low"\n\n[hooks]\n`);
  return path;
}

test.each([
  "absolute home",
  "relative home from a symlink",
] as const)("C-CODEX-24 C-E2E-24 C-API-23 C-CODEX-14 list and set use only the session shell's %s", async (layout) => {
  const root = realpathSync(tempDir());
  const elwoodConfigPath = sandboxCodexHome(root);
  const sessionConfigPath = writeCodexConfigFile(
    join(root, "worktrees", "codex-home"),
    "gpt-5.4-mini",
  );
  const detachedConfigPath = writeCodexConfigFile(join(root, "detached"), "gpt-5.3-codex-spark");
  const worktree = join(root, "worktrees", "feature");
  mkdirSync(worktree);
  const link = join(root, "feature-link");
  symlinkSync(worktree, link);
  const sessionCodexHomeShellExpression =
    layout === "absolute home" ? shellQuote(dirname(sessionConfigPath)) : "../codex-home";
  const launch = sessionsUnderProfile(sessionCodexHomeShellExpression, dirname(detachedConfigPath));
  const {
    session,
    index,
    selected: nativeHome,
  } = await launch(layout === "absolute home" ? worktree : link);
  expect(nativeHome).toBe(dirname(sessionConfigPath));
  await replayPicker(async () => {
    expect(await listMarkers(session, codexPickerCurrentMarkerOnly, index)).toEqual({
      current: ["gpt-5.5"],
      defaults: ["gpt-5.4-mini"],
    });
    const paths = [sessionConfigPath, elwoodConfigPath, detachedConfigPath];
    const before = paths.map((path) => readFileSync(path, "utf8"));
    ptys[index]!.writes.length = 0;
    const change = session.setModel("gpt-5.4");
    await driveSetModel(join(nativeHome, "config.toml"), switchedConfig, index);
    await change;
    expect(await listMarkers(session, codexPickerSplitMarkers, index)).toEqual({
      current: ["gpt-5.4"],
      defaults: ["gpt-5.5"],
    });
    expect(paths.map((path) => readFileSync(path, "utf8"))).toEqual(before);
  });
});

test("C-CODEX-24 C-E2E-24 two concurrent sessions list defaults from the homes their shells chose by PWD", async () => {
  const root = realpathSync(tempDir());
  const elwoodConfigPath = sandboxCodexHome(root);
  const first = join(root, "first");
  const second = join(root, "second");
  writeCodexConfigFile(join(first, "home"), "gpt-5.4-mini");
  writeCodexConfigFile(join(second, "home"), "gpt-5.4");
  const launch = sessionsUnderProfile('"$PWD/home"', dirname(elwoodConfigPath));
  const launches = await Promise.allSettled([launch(first), launch(second)]);
  const sessions = launches.map((result) => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
  expect(sessions.map(({ selected }) => selected)).toEqual([
    join(first, "home"),
    join(second, "home"),
  ]);
  const defaults = await replayPicker(() =>
    Promise.all(
      sessions.map(
        async ({ session, index }) =>
          (await listMarkers(session, codexPickerCurrentMarkerOnly, index)).defaults,
      ),
    ),
  );
  expect(defaults).toEqual([["gpt-5.4-mini"], ["gpt-5.4"]]);
});

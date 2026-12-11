/** Replay the native Codex catalog and select a model outside its first window (PRD §5.7). */
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import type { TerminalSize } from "../../src/index.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame, capturedWalk } from "../helpers/captured-frames.ts";
import { start } from "./backstop-harness.ts";
import { becomeReady, tempDir } from "./helpers.ts";
import { restoreCodexHome, sandboxCodexHome } from "./session-models-helpers.ts";

afterEach(restoreCodexHome);

const configuredDefault = 'model = "gpt-6-sol"\nmodel_reasoning_effort = "high"\n';

/** Advance the session clock and feed each native screen only after the expected key. */
async function pickerReplay(version: string, initialSize: TerminalSize) {
  const cwd = tempDir();
  const config = sandboxCodexHome(cwd);
  writeFileSync(config, 'model_reasoning_effort = "high"\n');
  const { session, paint, writes } = await start({ cwd, initialSize }, { version });
  await paint(codexTty(codexComposer));
  await becomeReady(session.elwoodSessionId, cwd);
  let consumed = 0;
  const afterKeys = async (keys: string[], next: string) => {
    await vi.advanceTimersByTimeAsync(300);
    // biome-ignore lint/suspicious/noMisplacedAssertion: Every test replays its expected PTY writes through this helper.
    expect(writes().slice(consumed)).toEqual(keys);
    consumed += keys.length;
    await paint(tty(next.trimEnd()));
  };
  return { session, afterKeys, config };
}

test.each([
  { target: "gpt-5.6-luna", label: "GPT-5.6-Luna", downCount: 9 },
  { target: "gpt-6.1-terra", label: "GPT-6.1 Terra", downCount: 2 },
])("C-API-23 C-API-24 C-CODEX-14 list all ten native models and switch to $target without changing the configured default", async ({
  target,
  label,
  downCount,
}) => {
  const { session, afterKeys, config } = await pickerReplay("0.172.0", { cols: 120, rows: 40 });
  const walk = capturedWalk("codex-0.172.0/model-picker/walk-down-from-top");
  const down = async (steps: number) => {
    await afterKeys(["/model", "\r"], walk.opening);
    for (const step of walk.steps.slice(0, steps)) await afterKeys([step.key], step.frame);
  };

  const listing = session.listModels();
  void listing.catch(() => undefined);
  await down(walk.steps.length);
  await afterKeys(["\u001b"], codexComposer);
  await vi.advanceTimersByTimeAsync(500);
  const models = await listing;
  expect(models.map(({ label }) => label)).toEqual([
    "GPT-6.2-Sol",
    "GPT-6.2-Astra",
    "GPT-6.1 Terra",
    "GPT-6.1-Sol",
    "GPT-6-Astra",
    "GPT-6-Sol",
    "GPT-6-Luna",
    "GPT-5.6-Sol",
    "GPT-5.6-Terra",
    "GPT-5.6-Luna",
  ]);
  expect(models.filter(({ isCurrent }) => isCurrent).map(({ id }) => id)).toEqual(["gpt-6.2-sol"]);
  expect(models.filter(({ isDefault }) => isDefault)).toEqual([]);
  writeFileSync(config, configuredDefault);

  const switching = session.setModel(target);
  void switching.catch(() => undefined);
  await down(downCount);
  const reasoning = capturedFrame("codex-0.164.0/model-picker/reasoning").replace(
    "GPT-6.1-Sol",
    label,
  );
  await afterKeys(["\r"], reasoning);
  // Codex writes these two root keys when the effort is confirmed.
  writeFileSync(config, `model = "${target}"\nmodel_reasoning_effort = "medium"\n`);
  await afterKeys(["\r"], `• Model changed to ${target} medium\n› `);
  await vi.advanceTimersByTimeAsync(500);
  await switching;
  expect(readFileSync(config, "utf8")).toBe(configuredDefault);

  const reopened = capturedWalk(`codex-0.175.0/model-picker/reopened-${target}`);
  const relisting = session.listModels();
  void relisting.catch(() => undefined);
  await afterKeys(["/model", "\r"], reopened.opening);
  for (const step of reopened.steps) await afterKeys([step.key], step.frame);
  await afterKeys(["\u001b"], codexComposer);
  await vi.advanceTimersByTimeAsync(500);
  const after = await relisting;
  expect(after.map(({ id }) => id)).toEqual(models.map(({ id }) => id));
  expect(after.filter(({ isCurrent }) => isCurrent).map(({ id }) => id)).toEqual([target]);
  expect(after.filter(({ isDefault }) => isDefault).map(({ id }) => id)).toEqual(["gpt-6-sol"]);
});

test("C-API-23 C-API-24 an 80-column picker preserves wrapped descriptions and reopens on the selected model", async () => {
  const { session, afterKeys, config } = await pickerReplay("0.175.0", { cols: 80, rows: 30 });
  const frame = (name: string) => capturedFrame(`codex-0.175.0/model-picker/narrow-${name}`);
  const listing = session.listModels();
  void listing.catch(() => undefined);
  await afterKeys(["/model", "\r"], frame("open"));
  await afterKeys(["\u001b"], codexComposer);
  await vi.advanceTimersByTimeAsync(500);
  const initial = await listing;
  expect(initial.map(({ id, description }) => [id, description])).toEqual([
    ["gpt-6-astra", "The fixture's default model."],
    [
      "gpt-6-luna",
      "A fallback fixture model whose intentionally long description cannot fit beside its name in the eighty-column picker, where esc back dismisses it.",
    ],
    ["gpt-6-sol", "Another model in the same picker."],
  ]);
  expect(initial.filter(({ isCurrent }) => isCurrent).map(({ id }) => id)).toEqual(["gpt-6-astra"]);
  writeFileSync(config, configuredDefault);
  const switching = session.setModel("gpt-6-luna");
  void switching.catch(() => undefined);
  await afterKeys(["/model", "\r"], frame("open"));
  await afterKeys(["\u001b[B"], frame("highlight"));
  await afterKeys(["\r"], frame("effort"));
  await afterKeys(["\r"], frame("confirmed"));
  await vi.advanceTimersByTimeAsync(500);
  await switching;
  const relisting = session.listModels();
  void relisting.catch(() => undefined);
  await afterKeys(["/model", "\r"], frame("reopened"));
  await afterKeys(["\u001b"], frame("confirmed"));
  await vi.advanceTimersByTimeAsync(500);
  const after = await relisting;
  expect(after.filter(({ isCurrent }) => isCurrent).map(({ id }) => id)).toEqual(["gpt-6-luna"]);
  expect(after.filter(({ isDefault }) => isDefault).map(({ id }) => id)).toEqual(["gpt-6-sol"]);
});

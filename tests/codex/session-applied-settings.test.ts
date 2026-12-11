/** Replay Codex's model-and-effort rollout after the selection Enter (PRD §5.3, C-API-24/55). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame, capturedWalk } from "../helpers/captured-frames.ts";
import { codexSettingsFixture } from "../helpers/codex-applied-settings-fixture.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, tempDir } from "./helpers.ts";
import { restoreCodexHome, sandboxCodexHome } from "./session-models-helpers.ts";

afterEach(restoreCodexHome);

test.each([
  "Low",
  "Balanced",
])("C-API-24 C-API-55 recorded settings confirm a Codex switch whose highlighted effort reads %s", async (effortLabel) => {
  const cwd = tempDir();
  sandboxCodexHome(cwd);
  const { session, paint, writes } = await start({ cwd });
  const { applied, nativeSessionId, original } = codexSettingsFixture;
  const rollout = join(cwd, "rollout.jsonl");
  const header = JSON.stringify({ type: "session_meta", payload: { id: nativeSessionId } });
  writeFileSync(rollout, `${header}\n${original}\n`, { mode: 0o600 });
  await paint(codexTty(codexComposer));
  await becomeReady(session.elwoodSessionId, cwd, {
    session_id: nativeSessionId,
    transcript_path: rollout,
  });

  const switched = vi.fn(() => {});
  const picked = session.setModel("gpt-6-astra", { timeoutMs: 5_000 }).then(switched);
  const queued = session.sendMessage("after the switch");
  const outcome = Promise.allSettled([picked, queued]);
  await vi.advanceTimersByTimeAsync(500);
  expect(writes()).toEqual(["/model", "\r"]);
  // The captured fifth row is highlighted. The current model is still the first row.
  const walk = capturedWalk("codex-0.172.0/model-picker/walk-down-from-top");
  await paint(tty(walk.steps[3]!.frame));
  await vi.advanceTimersByTimeAsync(250);
  expect(writes()).toEqual(["/model", "\r", "\r"]);
  const reasoning = capturedFrame("codex-0.164.0/model-picker/reasoning")
    .trim()
    .replace("GPT-6.1-Sol", "GPT-6-Astra")
    .replace("  1. Low", `› 1. ${effortLabel}`)
    .replace("› 2. Medium", "  2. Medium");
  await paint(tty(reasoning));
  await vi.advanceTimersByTimeAsync(250);
  expect(writes()).toEqual(["/model", "\r", "\r", "\r"]);

  appendFileSync(rollout, `${applied.replace("<text:24>", new Date().toISOString())}\n`);
  await vi.advanceTimersByTimeAsync(500);
  expect(switched).not.toHaveBeenCalled();
  expect(writes()).not.toContain(paste("after the switch"));
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(700);
  expect(switched).toHaveBeenCalledOnce();
  expect(writes().slice(-2)).toEqual([paste("after the switch"), "\r"]);
  expect(await outcome).toEqual([
    { status: "fulfilled", value: undefined },
    { status: "fulfilled", value: undefined },
  ]);
});

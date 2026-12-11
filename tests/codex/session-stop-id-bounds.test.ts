/** Codex tracks only bounded native IDs for physical prompt ownership (C-HOOK-15). */
import assert from "node:assert/strict";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, rolloutHeader } from "./helpers.ts";
import { ownershipHooks } from "./ownership-hooks.ts";

type Source = "submit hook" | "verified start";
const cases = [
  { source: "submit hook", unit: "T" },
  { source: "verified start", unit: "T" },
  { source: "submit hook", unit: "🦉" },
  { source: "verified start", unit: "🦉" },
] as const satisfies readonly { source: Source; unit: string }[];

test.each(cases)("C-HOOK-15 a $source must fit the native turn ID bound with $unit", async ({
  source,
  unit,
}) => {
  const { session, writes } = await start();
  assert(session instanceof CodexSessionImpl);
  const { submit, stop } = ownershipHooks(session);
  const file = join(session.cwd, "rollout.jsonl");
  writeFileSync(file, rolloutHeader("codex-1"), { mode: 0o600 });
  await becomeReady(session.elwoodSessionId, session.cwd, { transcript_path: file });
  const sent = session.sendPrompt("first");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  const held = session.sendMessage("held");
  void held.catch(() => {});
  const startTurn = async (turnId: string) => {
    switch (source) {
      case "submit hook":
        await submit(turnId, "first");
        return;
      case "verified start": {
        const payload = { type: "task_started", turn_id: turnId, root_turn_id: turnId };
        appendFileSync(file, `${JSON.stringify({ type: "event_msg", payload })}\n`);
        await vi.advanceTimersByTimeAsync(250);
      }
    }
  };
  const atLimit = unit.repeat(128 / unit.length);
  const oversized = `${atLimit}X`;
  await startTurn(oversized);
  expect(session.submissionOrder.ownsStop(oversized)).toBe(false);
  await stop(oversized);
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).not.toContain(paste("held"));
  await startTurn(atLimit);
  expect(session.submissionOrder.ownsStop(atLimit)).toBe(true);
  await stop(atLimit);
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste("first"), "\r", paste("held"), "\r"]);
  await held;
});

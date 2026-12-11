/** Live Claude session-only effort and post-turn model confirmation (PRD §5.3, C-API-24). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The canary worker calls this from its Node test.
import assert from "node:assert/strict";
import type { RunningStage } from "../../../scripts/canary/stages.ts";
import { claudeLastComposerClearance } from "../../../src/claude/composer/last.ts";
import type { ClaudeSessionApi } from "../../../src/index.ts";
import { openClaudePicker, savedClaudeModel } from "../claude-picker-oracle.ts";
import { waitFor } from "../wait-for.ts";
import { verifyCompaction } from "./compact.ts";
import { verifyModelPicker } from "./live-smoke.ts";

/** List and switch models after the survey's second turn, preserving the saved private-home default. */
export async function verifyClaudeModelPicker(
  { session }: { readonly session: ClaudeSessionApi },
  mark: (stage: RunningStage) => void,
): Promise<void> {
  const saved = savedClaudeModel();
  await verifyModelPicker(session, mark, switchAfterTurn);
  assert.deepEqual(
    savedClaudeModel(),
    saved,
    "session-only picker operations preserve the saved model",
  );
  await verifyCompaction(session, "claude", mark);
}

/** Apply session-only effort on Sonnet, then wait for the native switch warning. */
async function switchAfterTurn(session: ClaudeSessionApi, id: string): Promise<void> {
  const screen = () => session.terminal.snapshot().text;
  const waitForComposer = () =>
    waitFor(() => claudeLastComposerClearance(screen()), "idle Claude composer");
  await waitForComposer();
  assert.match(await openClaudePicker(session), /Low effort.*to adjust/i);
  await session.sendKeys("\u001b[C");
  await waitFor(() => /Medium effort.*to adjust/i.test(screen()), "medium effort selected");
  await session.sendKeys("s");
  await waitForComposer();
  assert.match(await openClaudePicker(session), /Medium effort.*to adjust/i);
  await session.sendKeys("\u001b");
  await waitForComposer();

  let sawWarning = false;
  const observer = session.terminal.xterm.onWriteParsed(() => {
    sawWarning ||= /^\s*Switch model\?\s*$/m.test(screen());
  });
  try {
    await session.setModel(id);
  } finally {
    observer.dispose();
  }
  assert.ok(sawWarning, "Claude displayed its post-turn model switch confirmation");
  assert.equal(session.status, "ready");
}

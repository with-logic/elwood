/** Live Claude session-only effort and post-turn model confirmation (PRD §5.3, C-API-24). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The canary worker calls this from its Node test.
import assert from "node:assert/strict";
import type { RunningStage } from "../../../scripts/canary/stages.ts";
import { claudeLastComposerClearance } from "../../../src/claude/composer/last.ts";
import type { ClaudeSessionApi } from "../../../src/index.ts";
import { openClaudePicker, savedClaudeModel } from "../claude-picker-oracle.ts";
import { waitFor } from "../wait-for.ts";
import { checkClaudeShortPane } from "./claude-short-pane.ts";
import { verifyCompaction } from "./compact.ts";
import { verifyModelPicker } from "./live-smoke.ts";

/** Check model, effort and the private-home default after two turns, then compact that conversation. */
export async function verifyClaudeModelAndCompaction(
  { session }: { readonly session: ClaudeSessionApi },
  mark: (stage: RunningStage) => void,
): Promise<void> {
  const saved = savedClaudeModel();
  mark("decision smoke: picker readiness");
  await session.waitForStatus((status) => status === "ready", 30_000);
  const beforeList = selection(await openClaudePicker(session));
  await session.sendKeys("\u001b");
  await waitForComposer(session);
  const { cols, rows } = session.terminal.snapshot();
  await verifyModelPicker(session, mark, async (session, id) => {
    await switchAfterTurn(session, id, beforeList);
    mark("decision smoke: Claude short-pane picker clearance");
    await checkClaudeShortPane(session);
  });
  await session.resize({ cols, rows });
  assert.deepEqual(
    savedClaudeModel(),
    saved,
    "session-only picker operations preserve the saved model",
  );
  await verifyCompaction(session, "claude", mark);
}

/** Read Claude's checked model row and the effort displayed at the initial cursor. */
function selection(picker: string) {
  const current = picker
    .split("\n")
    .find((row) => row.includes("✔"))
    ?.trim();
  const effort = /^\s*[○◐●◉◈] .*effort.*$/im.exec(picker)?.[0].trim();
  assert.ok(current && effort, "Claude picker showed its current model and effort");
  return { current, effort };
}

function waitForComposer(session: ClaudeSessionApi) {
  return waitFor(
    () => claudeLastComposerClearance(session.terminal.snapshot().text),
    "idle Claude composer",
  );
}

/** Apply session-only effort on Sonnet, then wait for the native switch warning. */
async function switchAfterTurn(
  session: ClaudeSessionApi,
  id: string,
  beforeList: ReturnType<typeof selection>,
): Promise<void> {
  const screen = () => session.terminal.snapshot().text;
  await waitForComposer(session);
  const afterList = selection(await openClaudePicker(session));
  assert.deepEqual(afterList, beforeList, "listing preserves the native current model and effort");
  assert.match(afterList.effort, /Low effort.*to adjust/i);
  await session.sendKeys("\u001b[C");
  await waitFor(() => /Medium effort.*to adjust/i.test(screen()), "medium effort selected");
  await session.sendKeys("s");
  await waitForComposer(session);
  assert.match(await openClaudePicker(session), /Medium effort.*to adjust/i);
  await session.sendKeys("\u001b");
  await waitForComposer(session);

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

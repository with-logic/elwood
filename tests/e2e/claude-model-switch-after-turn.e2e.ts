/** Real Claude model and effort changes after a turn has cached the conversation (PRD §5.3, C-API-24). */
import assert from "node:assert/strict";
import test from "node:test";
import { claudeLastComposerClearance } from "../../src/claude/composer/last.ts";
import { parseVersion } from "../../src/core/versions.ts";
import { type ClaudeSessionApi, startClaude } from "../../src/index.ts";
import { openClaudePicker } from "./claude-picker-oracle.ts";
import { notZsh, useExportingZdotdir } from "./exporting-zdotdir.ts";
import { cleanup, makeProject, skipIf, skipReason, skipTurns, waitFor } from "./helpers.ts";
import { claudeInstalled, pinInstalledClaude } from "./pinned/claude.ts";

test("C-API-24 Claude changes effort and switches models after a turn with Code Mode off and on", {
  skip: skipIf(skipReason("claude"), skipTurns, notZsh),
  timeout: 320_000,
}, async (t) => {
  const version = process.env["ELWOOD_MODEL_SWITCH_CLAUDE_VERSION"];
  if (version !== undefined) {
    assert.equal(parseVersion(version), version, "pin must be a Claude version");
    assert.ok(claudeInstalled(version), `Claude ${version} must be installed to pin it`);
  }
  const restoreVersion = version === undefined ? undefined : pinInstalledClaude(version);
  try {
    // Run sequentially in one test so the second launch cannot race the first one's cleanup.
    for (const mode of ["0", "1"] as const) {
      t.signal.throwIfAborted();
      t.diagnostic(`Claude ${version ?? "on PATH"}, Code Mode ${mode}`);
      const project = makeProject("claude");
      const restore = useExportingZdotdir(
        project.cwd,
        `export CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=${mode}`,
      );
      let session: ClaudeSessionApi | undefined;
      let stopHookReceived = false;
      try {
        session = await startClaude({
          ...project,
          model: "sonnet",
          reasoningEffort: "low",
          autotrust: true,
          highTrust: true,
          env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: mode },
          hooks: {
            Stop: () => {
              stopHookReceived = true;
            },
          },
        });
        await session.waitForStatus((status) => status === "ready", 60_000);
        await session.sendMessage("Reply exactly OK. Do not use tools.");
        await waitFor(() => stopHookReceived, "completed Claude turn", 90_000);
        await session.waitForStatus((status) => status === "ready", 30_000);
        await changeEffortForThisSession(session);
        const models = await session.listModels();
        const before = models.find((model) => model.isCurrent);
        assert.ok(before?.id);
        const target = models.find(
          (model) => model.label.startsWith("Haiku") && model.id !== before.id,
        );
        assert.ok(target?.id);
        const terminal = session.terminal;
        let sawModelWarning = false;
        const frames = terminal.xterm.onWriteParsed(() => {
          sawModelWarning ||= /^\s*Switch model\?\s*$/m.test(terminal.snapshot().text);
        });
        try {
          await session.setModel(target.id);
        } finally {
          frames.dispose();
        }
        assert.ok(sawModelWarning, "Claude displayed its post-turn model switch confirmation");
        assert.equal(session.status, "ready");
        assert.equal((await session.listModels()).find((model) => model.isCurrent)?.id, target.id);
      } finally {
        assert.ok(
          await cleanup(session).finally(restore),
          "Claude session shutdown was unconfirmed",
        );
      }
    }
  } finally {
    restoreVersion?.();
  }
});

// Claude has no runtime effort setter in Elwood. Drive its session-only picker and verify the
// selected effort by reopening the picker. Sonnet supports adjustable effort. Both checks share the same cached turn.
async function changeEffortForThisSession(session: ClaudeSessionApi): Promise<void> {
  const screen = () => session.terminal.snapshot().text;
  await waitFor(() => claudeLastComposerClearance(screen()), "Claude idle composer after Stop");
  if (!/Low effort.*to adjust/i.test(await openClaudePicker(session)))
    throw new Error("Claude picker did not start at low effort");
  await session.sendKeys("\u001b[C");
  await waitFor(() => /Medium effort.*to adjust/i.test(screen()), "medium effort in Claude picker");
  await session.sendKeys("s");
  await waitFor(() => claudeLastComposerClearance(screen()), "composer after applying effort");
  if (!/Medium effort.*to adjust/i.test(await openClaudePicker(session)))
    throw new Error("Claude picker did not retain medium effort");
  await session.sendKeys("\u001b");
  await waitFor(() => claudeLastComposerClearance(screen()), "composer after checking effort");
  await session.waitForStatus((status) => status === "ready", 30_000);
}

/** Real Claude model and effort changes after a turn has cached the conversation (PRD §5.3, C-API-24). */
import assert from "node:assert/strict";
import test from "node:test";
import { type ClaudeSessionApi, startClaude } from "../../src/index.ts";
import { notZsh, useExportingZdotdir } from "./exporting-zdotdir.ts";
import { cleanup, makeProject, skipIf, skipReason, skipTurns, waitFor } from "./helpers.ts";
import { pinInstalledClaude } from "./pinned/claude.ts";

for (const mode of ["0", "1"] as const) {
  test(`C-API-24 Claude changes effort and switches models after a turn with Code Mode ${mode}`, {
    skip: skipIf(skipReason("claude"), skipTurns, notZsh),
    timeout: 180_000,
  }, async (t) => {
    // The local reproduction pins 2.1.341. Without a pin the suite exercises the current CLI.
    const version = process.env["ELWOOD_MODEL_SWITCH_CLAUDE_VERSION"];
    if (version !== undefined) t.after(pinInstalledClaude(version));
    const project = makeProject("claude");
    const restore = useExportingZdotdir(
      project.cwd,
      `export CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=${mode}`,
    );
    let session: ClaudeSessionApi | undefined;
    let stopped = false;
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
            stopped = true;
          },
        },
      });
      await session.waitForStatus((status) => status === "ready", 60_000);
      await session.sendMessage("Reply exactly OK. Do not use tools.");
      await waitFor(() => stopped, "completed Claude turn", 90_000);
      await session.waitForStatus((status) => status === "ready", 30_000);
      await changeEffortForThisSession(session);
      const models = await session.listModels();
      const before = models.find((model) => model.isCurrent);
      assert.ok(before?.id);
      const target = models.find(
        (model) => model.label.startsWith("Haiku") && model.id !== before.id,
      );
      assert.ok(target?.id);
      await session.setModel(target.id);
      assert.equal(session.status, "ready");
      assert.equal((await session.listModels()).find((model) => model.isCurrent)?.id, target.id);
    } finally {
      await cleanup(session).finally(restore);
    }
  });
}

// Claude has no runtime effort setter in Elwood. Drive its session-only picker and verify the
// native receipt. Sonnet supports adjustable effort. Both checks share the same cached turn.
async function changeEffortForThisSession(session: ClaudeSessionApi): Promise<void> {
  const screen = () => session.terminal.snapshot().text;
  await session.sendKeys("/model\r");
  await waitFor(() => /Low effort.*to adjust/i.test(screen()), "low effort in Claude picker");
  await session.sendKeys("\u001b[C");
  await waitFor(() => /Medium effort.*to adjust/i.test(screen()), "medium effort in Claude picker");
  await session.sendKeys("s");
  await waitFor(
    () => /Set model to .* for this session only with medium effort/i.test(screen()),
    "Claude session-only effort change",
  );
  await session.waitForStatus((status) => status === "ready", 30_000);
}

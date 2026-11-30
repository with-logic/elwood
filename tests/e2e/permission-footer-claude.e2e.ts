/**
 * A real bypass-permissions Claude session whose version banner has scrolled away still
 * reads as Claude's own idle composer, with its permission footer or both visible rules.
 * Implements C-TRUST-01, C-API-55 and C-API-56.
 *
 * Check Elwood's composer predicates on the rendered footer and live cursor after closing
 * the native picker. A final API listing verifies that the session can open the picker again.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { claudeEmptyInputFrame } from "../../src/claude/composer/empty-input.ts";
import { liveClaudeIdleComposer } from "../../src/claude/composer/idle.ts";
import { claudeLastComposerClearance } from "../../src/claude/composer/last.ts";
import { claudeModelPicker } from "../../src/claude/model-picker.ts";
import { liveClaudeClearance } from "../../src/claude/screen-table.ts";
import { type ClaudeSessionApi, startClaude } from "../../src/index.ts";
import { cleanup, makeProject, skipIf, skipReason, waitFor } from "./helpers.ts";

const banner = /Claude Code v[\d.]+/;
const bypassFooter = /^\s*(?:-- INSERT -- )?⏵⏵ bypass permissions on \(shift\+tab to cycle\)/m;

test("C-TRUST-01 C-API-55 a bannerless bypass-permissions composer is recognized as idle", {
  skip: skipIf(skipReason("claude")),
  timeout: 240_000,
}, async (t) => {
  const project = makeProject("claude");
  let session: ClaudeSessionApi | undefined;
  try {
    // Thirty rows fit the folder-trust dialog that autotrust answers in this fresh folder.
    session = await startClaude({
      cwd: project.cwd,
      stateDir: project.stateDir,
      autotrust: true,
      highTrust: true,
      initialSize: { cols: 100, rows: 30 },
    });
    const live = session;
    const screen = () => live.terminal.snapshot().text;
    const bannerless = (label: string) =>
      waitFor(
        () => {
          const text = screen();
          return !banner.test(text) && bypassFooter.test(text) ? text : undefined;
        },
        label,
        10_000,
      ).catch((error: unknown) => {
        t.diagnostic(screen());
        throw error;
      });
    await waitFor(() => (live.status === "ready" ? true : undefined), "claude ready", 90_000);

    // Close the native picker in a 12-row pane, then use the smaller viewport
    // to move the welcome banner above the visible permission footer.
    await live.resize({ cols: 100, rows: 12 });
    await live.sendKeys("/model");
    await delay(400);
    await live.sendKeys("\r");
    await waitFor(
      () => (/Select model/.test(screen()) ? true : undefined),
      "hand-opened model picker",
      30_000,
    );
    await live.sendKeys("\u001b");
    await waitFor(
      () => (/Kept model as/.test(screen()) && !/Select model/.test(screen()) ? true : undefined),
      "model picker closed by Escape",
      30_000,
    );
    await live.resize({ cols: 100, rows: 10 });
    const closed = await bannerless("bannerless composer after the picker");
    assert.equal(claudeLastComposerClearance(closed), true, "last composer uses the native footer");
    await waitFor(
      () => (liveClaudeIdleComposer(() => live.terminal)(screen()) ? true : undefined),
      "live idle clearance on the bannerless composer",
      10_000,
    );
    await waitFor(
      () => (claudeEmptyInputFrame(live.terminal) ? true : undefined),
      "native empty input on the bannerless composer",
      10_000,
    );
    assert.equal(claudeModelPicker.isClear(closed), true, "the picker hold's release evidence");
    await waitFor(
      () =>
        liveClaudeClearance(() => live.terminal, claudeModelPicker.isClear)(screen())
          ? true
          : undefined,
      "live picker clearance on the bannerless composer",
      10_000,
    );
    for (const rows of [9, 8]) {
      await live.resize({ cols: 100, rows });
      const current = await waitFor(
        () => {
          const text = screen();
          const lower = text.split("\n").at(-1);
          return !(banner.test(text) || bypassFooter.test(text)) && lower === "─".repeat(100)
            ? text
            : undefined;
        },
        `bannerless footerless composer at ${rows} rows`,
        10_000,
      );
      await live.terminal.settled();
      assert.equal(liveClaudeIdleComposer(() => live.terminal)(current), true);
      assert.equal(
        liveClaudeClearance(() => live.terminal, claudeModelPicker.isClear)(current),
        true,
      );
      assert.ok(claudeEmptyInputFrame(live.terminal), "empty input at the viewport's lower edge");
    }
    await live.resize({ cols: 100, rows: 12 });
    const models = await live.listModels({ timeoutMs: 30_000 });
    assert.ok(models.length >= 1, "listModels runs after the hand-opened picker");
  } finally {
    await cleanup(session);
  }
});

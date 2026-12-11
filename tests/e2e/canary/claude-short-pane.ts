/** Native picker clearance at 10, 9 and 8 rows (C-TRUST-01, C-API-55/56, C-E2E-57). */
import { setTimeout as delay } from "node:timers/promises";
import { claudeEmptyInputFrame } from "../../../src/claude/composer/empty-input.ts";
import { claudeFooterMode } from "../../../src/claude/composer/footer.ts";
import { liveClaudeIdleComposer } from "../../../src/claude/composer/idle.ts";
import { claudeModelPicker } from "../../../src/claude/model-picker.ts";
import { liveClaudeClearance } from "../../../src/claude/screen-table.ts";
import type { E2eSession } from "../session-events.ts";
import { waitFor } from "../wait-for.ts";

/** Leaves the session at 100×12 for the model smoke's final listModels call. */
export async function checkClaudeShortPane(
  session: Pick<E2eSession, "resize" | "sendKeys" | "terminal">,
) {
  const { terminal } = session;
  const idle = liveClaudeIdleComposer(() => terminal);
  const pickerClear = liveClaudeClearance(() => terminal, claudeModelPicker.isClear);
  const resize = (rows: number) => session.resize({ cols: 100, rows });
  await resize(12);
  await session.sendKeys("/model");
  await delay(400);
  await session.sendKeys("\r");
  await waitFor(
    () => terminal.snapshot().text.includes("Select model"),
    "Claude model picker",
    10_000,
  );
  await session.sendKeys("\u001b");
  await waitFor(
    () => {
      const { text } = terminal.snapshot();
      return text.includes("Kept model as") && !text.includes("Select model");
    },
    "Escape closes Claude model picker",
    10_000,
  );

  for (const rows of [10, 9, 8]) {
    await resize(rows);
    await waitFor(
      () => {
        const frame = terminal.snapshot();
        const { text } = frame;
        const hasFooter = claudeFooterMode(text) === "⏵⏵ bypass permissions on";
        return (
          frame.rows === rows &&
          !/Claude Code v[\d.]+/.test(text) &&
          (rows === 10 ? hasFooter : !hasFooter && frame.lines.at(-1) === "─".repeat(frame.cols)) &&
          idle(text) &&
          pickerClear(text) &&
          claudeEmptyInputFrame(terminal) !== undefined
        );
      },
      `Claude idle composer at ${rows} rows`,
      10_000,
    );
  }
  await resize(12);
}

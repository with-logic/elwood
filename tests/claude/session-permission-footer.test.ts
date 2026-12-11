/**
 * Bannerless bypass-permissions composer at 10, 9 and 8 rows (C-TRUST-01, C-API-55/56).
 * permission-footer.json records Claude 2.1.345 with Code Mode off on 2026-12-11.
 * Each frame preserves its text, title and native cursor, with the temporary project path scrubbed.
 */
import { expect, test, vi } from "vitest";
import { claudeEmptyInputFrame } from "../../src/claude/composer/empty-input.ts";
import { liveClaudeIdleComposer } from "../../src/claude/composer/idle.ts";
import { claudeLastComposerClearance } from "../../src/claude/composer/last.ts";
import { claudeModelPicker } from "../../src/claude/model-picker.ts";
import { liveClaudeClearance } from "../../src/claude/screen-table.ts";
import { resizeRepaintMs } from "../../src/terminal/resize-repaint.ts";
import captures from "../fixtures/claude-2.1.345/permission-footer.json" with { type: "json" };
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { claudePicker } from "../helpers/model-pickers.ts";
import { start } from "./backstop-harness.ts";
import { ready } from "./login-helpers.ts";

const bypassFooter = /^\s*(?:-- INSERT -- )?⏵⏵ bypass permissions on \(shift\+tab to cycle\)/m;
const banner = /Claude Code v[\d.]+/;

test("C-TRUST-01 C-API-55 C-API-56 a bannerless bypass-permissions composer releases the picker across resizes", async () => {
  const { session, paint, draw, writes } = await start({
    autotrust: true,
    highTrust: true,
    initialSize: { cols: 100, rows: 30 },
  });
  await ready(session.cwd, session);
  expect(session.status).toBe("ready");
  const screen = () => session.terminal.snapshot().text;
  const resize = async (rows: number) => {
    await session.resize({ cols: 100, rows });
    await vi.advanceTimersByTimeAsync(resizeRepaintMs);
    expect(session.terminal.snapshot().rows).toBe(rows);
  };
  const idle = liveClaudeIdleComposer(() => session.terminal);
  const pickerClear = liveClaudeClearance(() => session.terminal, claudeModelPicker.isClear);

  await resize(12);
  await session.sendKeys("/model");
  await vi.advanceTimersByTimeAsync(400);
  await session.sendKeys("\r");
  expect(writes()).toEqual(["/model", "\r"]);
  await draw(nativeFrameOutput(captures.picker));
  expect(screen()).toContain("Select model");
  await session.sendKeys("\u001b");
  expect(writes().at(-1)).toBe("\u001b");
  await draw(nativeFrameOutput(captures.closed12));
  expect(screen()).toContain("Kept model as");
  expect(screen()).not.toContain("Select model");

  await resize(10);
  await draw(nativeFrameOutput(captures[10]));
  const footer = screen();
  expect(footer).not.toMatch(banner);
  expect(footer).toMatch(bypassFooter);
  expect(claudeLastComposerClearance(footer)).toBe(true);
  expect(idle(footer)).toBe(true);
  expect(claudeEmptyInputFrame(session.terminal)).toBeDefined();
  expect(claudeModelPicker.isClear(footer)).toBe(true);
  expect(pickerClear(footer)).toBe(true);

  const expectFooterless = async (rows: 9 | 8) => {
    await resize(rows);
    await draw(nativeFrameOutput(captures[rows]));
    const clipped = screen();
    expect(clipped, `${rows}-row pane`).not.toMatch(banner);
    expect(clipped, `${rows}-row pane`).not.toMatch(bypassFooter);
    expect(clipped.split("\n").at(-1), `${rows}-row lower rule`).toBe("─".repeat(100));
    expect(idle(clipped), `${rows}-row idle composer`).toBe(true);
    expect(pickerClear(clipped), `${rows}-row picker clearance`).toBe(true);
    expect(claudeEmptyInputFrame(session.terminal), `${rows}-row empty input`).toBeDefined();
  };
  await expectFooterless(9);
  await expectFooterless(8);

  await resize(12);
  await draw(nativeFrameOutput(captures.closed12));
  const beforeList = writes().length;
  const listing = session.listModels({ timeoutMs: 10_000 });
  void listing.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(500);
  expect(writes().slice(beforeList).join("")).toBe("/model\r");
  // The complete catalog fixture lets the public operation list and close its second picker.
  await paint(claudePicker);
  await vi.advanceTimersByTimeAsync(250);
  expect(writes().at(-1)).toBe("\u001b");
  await draw(nativeFrameOutput(captures.closed12));
  await vi.advanceTimersByTimeAsync(1_000);
  expect((await listing).map((option) => option.id)).toEqual([
    "default",
    "opus",
    "fable",
    "sonnet",
    "haiku",
  ]);
});

/** The complete and clipped Claude 2.1.332 composer after its picker closes (PRD §5.4). */
import { expect, test, vi } from "vitest";
import { claudeEmptyInputFrame } from "../../src/claude/composer/empty-input.ts";
import { liveClaudeIdleComposer } from "../../src/claude/composer/idle.ts";
import { claudeModelPicker } from "../../src/claude/model-picker.ts";
import { liveClaudeClearance } from "../../src/claude/screen-table.ts";
import { startClaude } from "../../src/index.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";
import { installFakes, ptys, resetFakes, tempDir } from "../claude/helpers.ts";
import { instructionsLoaded } from "../claude/login-helpers.ts";
import { type NativeFrame, nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { claudePickerViewport } from "../helpers/model-dialog-viewports.ts";
import { asScreen } from "../helpers/model-pickers.ts";

const rule = "─".repeat(100);
const nativeRows = [
  " ▝▝   ▝▝   PRIVATE_PROJECT",
  "",
  "",
  "❯ /model",
  "  ⎿  Kept model as Opus 5.5 (default)",
  "  <account notice>",
  rule,
  "❯ ",
  rule,
];
const capture = (rows: readonly string[], changes: Partial<NativeFrame> = {}): NativeFrame => ({
  text: rows.join("\n"),
  cursorX: 2,
  cursorY: rows.length - 2,
  title: "✳ Claude Code",
  visible: true,
  ...changes,
});

async function replay(rows: number, frame: NativeFrame) {
  const terminal = createHeadlessTerminal({ cols: 100, rows }, () => {});
  try {
    await terminal.writeOutput(nativeFrameOutput(frame));
    const text = terminal.snapshot().text;
    return {
      idle: liveClaudeIdleComposer(() => terminal)(text),
      picker: liveClaudeClearance(() => terminal, claudeModelPicker.isClear)(text),
      empty: claudeEmptyInputFrame(terminal) !== undefined,
    };
  } finally {
    terminal.dispose();
  }
}

test.each([
  8, 9,
])("C-TRUST-01 C-API-55 C-API-56 the last fenced composer proves an idle %s-row pane", async (height) => {
  expect(await replay(height, capture(nativeRows.slice(-height)))).toEqual({
    idle: true,
    picker: true,
    empty: true,
  });
});

test.each([
  { label: "a taller viewport", rows: ["", ...nativeRows] },
  {
    label: "the native seven-row clipped composer",
    rows: nativeRows.slice(2, -1),
    change: { cursorY: 6 },
  },
  { label: "an unseen input cursor", rows: nativeRows, change: { visible: false } },
  { label: "a cursor on an earlier row", rows: nativeRows, change: { cursorY: 5 } },
  { label: "a cursor in an earlier column", rows: nativeRows, change: { cursorX: 1 } },
  { label: "no upper rule", rows: [...nativeRows.slice(0, 6), "", "❯ ", rule] },
  {
    label: "non-rule text above the input",
    rows: [...nativeRows.slice(0, 6), "x".repeat(100), "❯ ", rule],
  },
  {
    label: "non-rule text at the viewport edge",
    rows: [...nativeRows.slice(0, -1), "x".repeat(100)],
  },
  {
    label: "a row without Claude's caret",
    rows: [...nativeRows.slice(0, 7), "Enter a value", rule],
  },
  { label: "a truncated lower rule", rows: [...nativeRows.slice(0, -1), rule.slice(1)] },
  { label: "an option caret", rows: [...nativeRows.slice(0, 7), "❯ 1. Yes", rule] },
  { label: "only two rows", rows: ["❯ ", rule] },
])("C-TRUST-01 C-API-56 $label supplies no live composer evidence", async ({ rows, change }) => {
  expect(await replay(rows.length, capture(rows, change))).toEqual({
    idle: false,
    picker: false,
    empty: false,
  });
});

test.each([
  { label: "a working footer", content: ["  esc to interrupt"] },
  {
    label: "a permission dialog",
    content: ["Do you want to continue?", "   1. Yes", " Esc to cancel"],
  },
])("C-TRUST-01 $label retains the hold above a footerless empty input", async ({ content }) => {
  const rows = [...nativeRows.slice(0, 6 - content.length), ...content, ...nativeRows.slice(-3)];
  expect(await replay(rows.length, capture(rows))).toEqual({
    idle: false,
    picker: false,
    empty: true,
  });
});

test("C-TRUST-01 a named composer keeps its upper-rule evidence in a short pane", async () => {
  const rows = [...nativeRows.slice(0, 6), `${"─".repeat(92)} Trial ─`, "❯ ", rule];
  expect(await replay(rows.length, capture(rows))).toEqual({
    idle: true,
    picker: true,
    empty: true,
  });
});

test("C-API-55 a closed foreign picker releases a queued message in a footerless pane", async () => {
  installFakes();
  const cwd = tempDir();
  const session = await startClaude({ cwd, initialSize: { cols: 120, rows: 30 } });
  const pty = ptys[0]!;
  try {
    await pty.dispatchHook(session.elwoodSessionId, instructionsLoaded(cwd));
    await expect.poll(() => session.status).toBe("ready");
    pty.emitData(asScreen(claudePickerViewport));
    await session.terminal.settled();
    vi.useFakeTimers();
    const sent = session.sendMessage("after the picker");
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(250);
    expect(pty.writes).toEqual([]);

    await session.resize({ cols: 100, rows: 9 });
    pty.emitData(nativeFrameOutput(capture(nativeRows)));
    await vi.advanceTimersByTimeAsync(800);
    expect(pty.writes).toEqual(["\u001b[200~after the picker\u001b[201~", "\r"]);
    await sent;
  } finally {
    vi.useRealTimers();
    await session.stop();
    resetFakes();
  }
});

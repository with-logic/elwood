/** The complete and clipped Claude 2.1.332 composer after its picker closes (PRD §5.4). */
import { expect, test } from "vitest";
import { claudeEmptyInputFrame } from "../../src/claude/composer/empty-input.ts";
import { liveClaudeIdleComposer } from "../../src/claude/composer/idle.ts";
import { claudeModelPicker } from "../../src/claude/model-picker.ts";
import { liveClaudeClearance } from "../../src/claude/screen-table.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";
import { capture, nativeRows, rule } from "../fixtures/claude-footerless-composer.ts";
import { type NativeFrame, nativeFrameOutput } from "../fixtures/native-input-frame.ts";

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
    rows: [...nativeRows.slice(2, -1), ""],
  },
  { label: "an unseen input cursor", rows: nativeRows, change: { visible: false } },
  { label: "a cursor on an earlier row", rows: nativeRows, change: { cursorY: 5 } },
  { label: "a cursor in an earlier column", rows: nativeRows, change: { cursorX: 1 } },
  { label: "no upper rule", rows: [...nativeRows.slice(0, 6), "", "❯ ", rule] },
  {
    label: "a shortened plain upper rule",
    rows: [...nativeRows.slice(0, 6), rule.slice(1), "❯ ", rule],
  },
  {
    label: "a shortened named upper rule",
    rows: [...nativeRows.slice(0, 6), "─── Trial ─", "❯ ", rule],
  },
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
  { label: "a working footer", content: ["  esc to interrupt"], empty: true },
  { label: "a partial questionnaire", content: [rule, " ☐ Choose a color"], empty: true },
  {
    label: "a permission dialog",
    content: ["Do you want to continue?", "   1. Yes", " Esc to cancel"],
    empty: false,
  },
  { label: "a partial trust header", content: [" Quick safety check:"], empty: false },
  { label: "a partial permission option", content: [" ❯ 1. Yes"], empty: false },
  { label: "a partial permission hint", content: [" Esc to cancel · Tab to amend"], empty: false },
])("C-TRUST-01 $label retains the hold above a footerless empty input", async ({
  content,
  empty,
}) => {
  const rows = [...nativeRows.slice(0, 6 - content.length), ...content, ...nativeRows.slice(-3)];
  expect(await replay(rows.length, capture(rows))).toEqual({
    idle: false,
    picker: false,
    empty,
  });
});

test("C-TRUST-01 transcript questions and submitted numbers do not look like native permission fragments", async () => {
  const rows = [
    ...nativeRows.slice(0, 4),
    "❯ 1. Quote this",
    "  Do you want to proceed?",
    ...nativeRows.slice(-3),
  ];
  expect(await replay(rows.length, capture(rows))).toEqual({
    idle: true,
    picker: true,
    empty: true,
  });
});

test.each([
  `${"─".repeat(92)} Trial ─`,
  `${"─".repeat(93)} 旅程 ─`,
  `${"━".repeat(92)} Trial ━`,
])("C-TRUST-01 a full-width named upper rule proves the short composer", async (upperRule) => {
  const rows = [...nativeRows.slice(0, 6), upperRule, "❯ ", rule];
  expect(await replay(rows.length, capture(rows))).toEqual({
    idle: true,
    picker: true,
    empty: true,
  });
});

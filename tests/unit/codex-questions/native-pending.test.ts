/** Bound deferred-submission evidence to the current native work region (PRD §4, §5.10). */
import { expect, test } from "vitest";
import { questionView } from "../../../src/codex/questions/frame.ts";
import {
  blankOrPendingMessages,
  nativeQuestionFragment,
  observeNativePendingPanel,
} from "../../../src/codex/questions/native-pending.ts";
import { frame } from "./helpers.ts";
import { nativeFrame } from "./native-frame.ts";

const nativePendingPrompts = (input: ReturnType<typeof frame>) =>
  observeNativePendingPanel(input, false).prompts;

test("a pending submission survives before the editor finishes painting", () => {
  const working = "• Working (3s • esc to interrupt)";
  const pending =
    "• Messages to be submitted after next tool call (press esc to interrupt and send immediately)\n  ↳ > Q\n\n    Blue";
  expect([...nativePendingPrompts(frame(`${working}\n${pending}`))]).toEqual(["Q"]);
  expect([...nativePendingPrompts(frame(`${pending}\n${working}`))]).toEqual([]);
});

test("unanchored pending rows cannot identify a current submission", () => {
  expect(
    nativePendingPrompts(frame("• Messages to be submitted after next tool call\n  ↳ > Q")),
  ).toEqual([]);
});

test.each([
  "›",
  "»",
])("C-QUESTION-04 the %s composer ends pending-submission evidence", (marker) => {
  const text =
    "• Working (3s • esc to interrupt)\n" +
    `${header}\n  ↳ > Q\n\n    Blue\n` +
    `${marker} Ask Codex to do anything\n  ↳ > unrelated history`;
  expect(nativePendingPrompts(frame(text))).toEqual(["Q"]);
});

test("a blank row ends bounded quotation before a partially painted panel", () => {
  expect(
    nativeQuestionFragment(frame("• Explanation:\n  Quoted body\n\n  Question 1/2 (2 unanswered)")),
  ).toBe(true);
});

// Captured while Codex had not yet submitted the literal answer: the hidden cursor is parked
// after the working row's glyph, and the pending-message block sits between it and the panel.
const pending = nativeFrame("remaining-color-pending-literal.json", "0.172.0");
// The same moment in an 80-column pane, where Codex wraps the header onto a second row.
const wrapped = nativeFrame("remaining-color-pending-literal-80.json", "0.172.0");
/** The rows between the parked cursor's working row and the queued panel. */
const betweenRows = (frame: typeof pending) =>
  frame.lines
    .slice(frame.cursorRow + 1, frame.lines.lastIndexOf("• Queued follow-up inputs"))
    .map((row) => row.trimEnd());
const between = betweenRows(pending);
const [header, item] = between.filter((row) => row !== "");
// The header as Codex 0.163.0 wrapped it at another point in a 60-column pane
// (`codex-0.163.0/questions/editor/queued-long-typed-narrow.json`).
const narrow = nativeFrame("editor/queued-long-typed-narrow.json").lines.slice(3, 6);

test("C-QUESTION-04 a re-cased wrapped header preserves the original pending prompt", () => {
  const lines = wrapped.lines.map((row) =>
    row
      .replace("Messages to be submitted", "MESSAGES  to be Submitted")
      .replace("press esc to interrupt", "Press ESC  to interrupt")
      .replace("  immediately)", "  IMMEDIATELY)"),
  );
  const changed = { ...wrapped, lines, text: lines.join("\n") };
  expect(nativePendingPrompts(changed)).toEqual(["ELWOOD_ASYNC_LITERAL: Enter the literal"]);
  expect(questionView(changed)?.kind).toBe("queued");
});

test.each([
  ["an incomplete redraw", [narrow[0]!, item!]],
  ["only the heading", [header!.split(" (")[0]!, item!]],
  ["an intervening screen row", ["Refreshing", ...between]],
  ["a misaligned continuation", [narrow[0]!, narrow[1]!.trimStart(), item!]],
])("C-QUESTION-04 %s supplies no pending submission", (_, panel) => {
  const rows = [...pending.lines.slice(0, pending.cursorRow + 1), ...panel];
  expect(nativePendingPrompts(frame(rows.join("\n")))).toEqual([]);
});

test("C-QUESTION-04 a later screen region ends a pending block", () => {
  const rows = [...pending.lines.slice(0, pending.cursorRow + 1), ...between, "Refreshing", item!];
  expect(nativePendingPrompts(frame(rows.join("\n")))).toEqual([
    "ELWOOD_ASYNC_LITERAL: Enter the literal",
  ]);
});

test.each([
  [140, pending, 3],
  [80, wrapped, 4],
])("a hidden cursor above Codex's pending answers keeps the remaining choice at %i columns", (cols, frame, rows) => {
  expect(frame.cols).toBe(cols);
  expect(betweenRows(frame).filter((row) => row !== "")).toHaveLength(rows);
  expect(questionView(frame)).toMatchObject({ kind: "queued", count: 1, index: 0, selected: 0 });
});

test.each([
  ["blank rows", ["", ""], true],
  ["the captured block", between, true],
  ["a header a narrow pane wrapped", narrow, true],
  ["deeper answer rows", [header!, item!, "      indented", "    › caret-tail"], true],
  [
    "two pending answers",
    [header!, item!, "    Blue", "  ↳ > ELWOOD_ASYNC_SIZE: Which size?", "    Large"],
    true,
  ],
  ["the header alone", ["", header!, ""], false],
  ["the header's first words alone", [narrow[0]!, item!], false],
  ["the header quoted inside a message", [`    ${header}`, item!], false],
  ["a header ending in a separate cell", [narrow[0]!, narrow[1]!.trimStart(), item!], false],
  ["an item row first", [item!, header!], false],
  ["an unindented answer row", [header!, item!, "  Type your answer"], false],
  ["an unrelated row", ["", "unrelated dialog", ""], false],
])("the rows between the working row and the panel: %s", (_, rows, expected) => {
  expect(blankOrPendingMessages(rows)).toBe(expected);
});

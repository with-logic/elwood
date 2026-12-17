/** A free-text answer field must follow the complete native title on the current page (C-QUESTION-04). */
import { expect, test } from "vitest";
import { freeTextEditorRow } from "../../../src/codex/questions/draft.ts";
import { questionView } from "../../../src/codex/questions/frame.ts";
import { captured, withDrawnRows } from "./helpers.ts";

const view = { ...questionView(captured("async-editor-first.txt"))!, index: 1 };
test.each([
  { rows: ["", "2 of 2", "", "First row", "and", "last row", "", "Type your answer"], start: 7 },
  { rows: ["2 of 2", "First row and la", "st row", "", "Type your answer"], start: 4 },
  { rows: ["1 of 2", "First row", "and last row", "", "Type your answer"], start: -1 },
  { rows: ["2 of 2", ""], start: -1 },
  { rows: ["2 of 2", "First row", "and last row"], start: -1 },
  { rows: ["2 of 2", "First row", "", "and last row", "", "Type your answer"], start: -1 },
  { rows: ["2 of 2", "First row", "and last row", ""], start: -1 },
])("accepts only the complete title and field in $rows", ({ rows, start }) => {
  expect(freeTextEditorRow(withDrawnRows(view, rows), "First row and last row")).toBe(start);
});

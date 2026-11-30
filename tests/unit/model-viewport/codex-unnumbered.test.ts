/**
 * Codex 0.172.0 numbers only picker rows 1-9; row 10 and later are drawn unnumbered in the
 * same columns and read by position, one past the row above. A row nothing places, or one
 * out of the window's columns, is not read, so the window fails closed (PRD §5.7, C-API-23,
 * C-API-24).
 */
import { expect, test } from "vitest";
import { codexModelPicker } from "../../../src/codex/model-picker.ts";
import { listPickerModels } from "../../../src/core/models/picker.ts";
import type { ModelViewport } from "../../../src/core/models/viewport/types.ts";
import { capturedFrame, capturedWalk } from "../../helpers/captured-frames.ts";
import { down, escapeKey, io, replay } from "../claude-picker-walk-replay.ts";

const walk = capturedWalk("codex-0.172.0/model-picker/walk-down-from-top");
const unselected = capturedFrame("codex-0.172.0/model-picker/row-ten-unselected");
const bottomStep = walk.steps.at(-1);
if (bottomStep === undefined) throw new Error("Codex picker walk fixture has no bottom step");
const bottom = bottomStep.frame;
const rowTen = "›     GPT-5.6-Luna          Legacy fast model for simpler tasks.";

/** The ten models of the captured account, in picker order. */
const catalog = [
  "gpt-6.2-sol",
  "gpt-6.2-astra",
  "gpt-6.1-terra",
  "gpt-6.1-sol",
  "gpt-6-astra",
  "gpt-6-sol",
  "gpt-6-luna",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
];

const modelRows = (viewport: ModelViewport | undefined) =>
  viewport?.items.flatMap((item) => (item.kind === "model" ? [item.row] : []));

/** The bottom window scrolled one further: rows 4-11, with `indent` cells before row 11. */
const frameWithRowEleven = (indent: number) =>
  bottom
    .replace(/^ {2}3\. .*\n/mu, "")
    .replace(
      `${rowTen}\n`,
      `${rowTen}\n${" ".repeat(indent)}${"GPT-5.6-Nova".padEnd(28 - indent)}Synthetic.\n`,
    );

test.each([
  ["selected", bottom, 7],
  ["unselected", unselected, 6],
] as const)("C-API-24 the unnumbered row 10 is read by position, %s", (_state, frame, cursorItemIndex) => {
  const viewport = codexModelPicker.parse(frame).viewport;
  expect(viewport).toMatchObject({ offset: 2, cursorItemIndex });
  const rows = modelRows(viewport);
  expect(rows?.map((row) => row.absoluteRowNumber)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
  expect(rows?.at(-1)?.option).toEqual({
    id: "gpt-5.6-luna",
    label: "GPT-5.6-Luna",
    description: "Legacy fast model for simpler tasks.",
    isCurrent: false,
    isDefault: false,
    raw: cursorItemIndex === 7 ? rowTen : rowTen.slice(1).trimStart(),
  });
  expect(codexModelPicker.activeDialog(frame, { opened: true })).toBe("picker");
});

test("C-API-24 a second unnumbered row is read as the row after the first", () => {
  const viewport = codexModelPicker.parse(frameWithRowEleven(6)).viewport;
  expect(viewport).toMatchObject({ offset: 3, cursorItemIndex: 6 });
  const rows = modelRows(viewport);
  expect(rows?.map((row) => row.absoluteRowNumber)).toEqual([4, 5, 6, 7, 8, 9, 10, 11]);
  expect(rows?.at(-1)?.option.id).toBe("gpt-5.6-nova");
});

test("C-API-23 a ten-model Codex picker lists every row, the unnumbered one included", async () => {
  const terminal = replay(walk);
  const models = await listPickerModels(io(terminal), codexModelPicker, 2_000);
  expect(models.map((model) => model.id)).toEqual(catalog);
  expect(models.filter((model) => model.isCurrent).map((model) => model.id)).toEqual([
    "gpt-6.2-sol",
  ]);
  // Down to the last row and no further (Codex wraps there), then Escape.
  expect(terminal.inputs).toEqual([...new Array<string>(9).fill(down), escapeKey]);
});

test.each([
  [
    "an unnumbered row with no numbered row above it",
    (frame: string) => frame.replace(/(?<=↑\n)(?: {2}\d\..*\n)+/u, ""),
  ],
  [
    "an unnumbered row one column left of where `10. ` ends",
    (frame: string) => frame.replace("›     GPT-5.6-Luna  ", "›    GPT-5.6-Luna   "),
  ],
  [
    "an unnumbered row with its description out of the window's column",
    (frame: string) => frame.replace("Luna          Legacy", "Luna           Legacy"),
  ],
  ["an unnumbered row 11 one column right of where `11. ` ends", () => frameWithRowEleven(7)],
  [
    "row 9 drawn in its own columns without its number",
    (frame: string) => frame.replace("  9. GPT-5.6-Terra", "     GPT-5.6-Terra"),
  ],
  [
    "a one-column line out of alignment after row 9",
    (frame: string) => frame.replace(rowTen, "                           simpler tasks."),
  ],
] as const)("C-API-24 %s is not read as a row, so the window fails closed", (_description, edit) => {
  const frame = edit(bottom);
  expect(frame).not.toBe(bottom);
  expect(codexModelPicker.parse(frame).viewport).toBeUndefined();
  expect(codexModelPicker.activeDialog(frame, { opened: true })).not.toBe("picker");
});

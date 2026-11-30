/** Codex picker descriptions wrap within their column in an 80-column pane (C-API-23/24). */
import { expect, test } from "vitest";
import { codexModelPicker } from "../../../src/codex/model-picker.ts";
import { listPickerModels, setPickerModel } from "../../../src/core/models/picker.ts";
import { capturedFrame, capturedWalk } from "../../helpers/captured-frames.ts";
import { codexPickerCurrentMarkerOnly, codexReasoningScreen } from "../../helpers/model-pickers.ts";
import { down, escapeKey, io, replay } from "../model-picker-walk-replay.ts";
import { scripted } from "../scripted-terminal.ts";

const walk = capturedWalk("codex-0.172.0/model-picker/walk-wrapped-80-cols");
const unscrolled = capturedFrame("codex-0.172.0/model-picker/unscrolled-wrapped-80-cols");
const authority = { opened: true };
const continuation = "                            professional work.";
const astraDescription = "Our most capable model for complex coding and professional work.";

test("C-API-23 an 80-column Codex picker lists all models and joins wrapped descriptions", async () => {
  const terminal = replay(walk);
  const models = await listPickerModels(io(terminal), codexModelPicker, 2_000);
  expect(models.map((model) => model.id)).toEqual([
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
  ]);
  expect(models[1]?.description).toBe(astraDescription);
  expect(models.at(-1)?.description).toBe(
    "Legacy fast model for simpler tasks that still need a description to wrap in this pane.",
  );
  expect(terminal.inputs).toEqual([...new Array<string>(9).fill(down), escapeKey]);
});

test("C-API-24 a wrapped Codex picker with no scroll markers is a complete dialog", () => {
  expect(codexModelPicker.activeDialog(unscrolled, authority)).toBe("picker");
  const parsed = codexModelPicker.parse(unscrolled);
  expect(parsed.viewport).toMatchObject({ offset: 0, remainingBelow: 0, cursorItemIndex: 0 });
  expect(parsed.rows.map((row) => row.absoluteRowNumber)).toEqual([1, 2, 3]);
  expect(parsed.options[1]).toMatchObject({
    description: astraDescription,
    raw: "2. GPT-6.2-Astra          Our most capable model for complex coding and",
  });
});

test("C-API-24 multiple contiguous lines stay with the Codex description above them", () => {
  const frame = unscrolled.replace(
    continuation,
    `${continuation}\n                            Additional text.`,
  );
  expect(codexModelPicker.activeDialog(frame, authority)).toBe("picker");
  expect(codexModelPicker.parse(frame).options[1]?.description).toBe(
    `${astraDescription} Additional text.`,
  );
});

test.each([
  "press esc back to close the tool.",
  "esc back",
  "Select Model and Effort",
])("C-API-24 a wrapped description can say %s", (fragment) => {
  const frame = unscrolled.replace("professional work.", fragment);
  expect(codexModelPicker.activeDialog(frame, authority)).toBe("picker");
  expect(codexModelPicker.parse(frame).options[1]?.description).toBe(
    `Our most capable model for complex coding and ${fragment}`,
  );
});

test("C-API-24 a wide label places its continuation in terminal columns", () => {
  const frame = unscrolled.replace("GPT-6.2-Astra          ", "GPT-6.2-界stra         ");
  expect(codexModelPicker.activeDialog(frame, authority)).toBe("picker");
  expect(codexModelPicker.parse(frame).options[1]?.description).toBe(astraDescription);
});

test("C-API-24 a wide label places the unnumbered tenth row and joins its description", () => {
  const bottom = walk.steps.at(-1)?.frame;
  if (bottom === undefined) throw new Error("Codex picker walk fixture has no bottom step.");
  const frame = bottom.replace("GPT-5.6-Luna          ", "GPT-5.6-界una         ");
  const parsed = codexModelPicker.parse(frame);
  expect(parsed.viewport).toMatchObject({ offset: 2, cursorItemIndex: 7 });
  expect(parsed.rows.at(-1)).toMatchObject({
    absoluteRowNumber: 10,
    option: {
      id: "gpt-5.6-界una",
      description:
        "Legacy fast model for simpler tasks that still need a description to wrap in this pane.",
    },
  });
});

test("C-API-24 confirms the target after widening a wrapped Codex picker", async () => {
  const terminal = scripted(unscrolled);
  const wider = unscrolled
    .replace(`\n${continuation}`, " professional work.")
    .replace("\n                            and computer use.", " and computer use.")
    .replace("› 1.", "  1.")
    .replace("  2.", "› 2.");
  const frames = [wider, codexReasoningScreen, "• Model changed to gpt-6.2-astra medium\n› "];
  terminal.onInput = () => {
    terminal.text = frames.shift() ?? terminal.text;
  };
  await setPickerModel(io(terminal), codexModelPicker, "gpt-6.2-astra", 1_000);
  expect(terminal.inputs).toEqual([down, "\r", "\r"]);
});

test("C-API-24 older complete Codex pickers keep the legacy navigation path", () => {
  expect(codexModelPicker.activeDialog(codexPickerCurrentMarkerOnly, authority)).toBe("picker");
  expect(codexModelPicker.parse(codexPickerCurrentMarkerOnly).viewport).toBeUndefined();
});

test.each([
  ["another column", ` ${continuation}`],
  ["a caret in the description column", "                            › a prompt"],
  ["a reply in the description column", "                            • a reply"],
  ["a gap before the continuation", `\n${continuation}`],
])("C-API-24 a wrapped Codex picker rejects %s", (_name, replacement) => {
  const frame = walk.opening.replace(continuation, replacement);
  expect(codexModelPicker.activeDialog(frame, authority)).toBeUndefined();
});

test("C-API-24 wrapped descriptions still need a closing hint and an owned picker", () => {
  expect(codexModelPicker.activeDialog(unscrolled, { opened: false })).toBeUndefined();
  expect(
    codexModelPicker.activeDialog(unscrolled.replace("enter select · esc back", ""), authority),
  ).toBeUndefined();
  expect(codexModelPicker.activeDialog(`${unscrolled}\n› a prompt`, authority)).toBeUndefined();
});

test("C-API-24 a continuation that reads like a hint cannot close the picker", () => {
  const frame = unscrolled
    .replace("and computer use.", "esc back")
    .replace("enter select · esc back", "");
  expect(codexModelPicker.activeDialog(frame, authority)).toBeUndefined();
});

/** Composer classification combines the caret-owned row, native footer, and dialog evidence. */
import { expect, test } from "vitest";
import { classifyLiveInputComposer } from "../../../src/codex/screen/live-input/composer.ts";

const composer = "› Ask Codex to do anything";
const status = "  GPT-6-Luna low · /project";
const title = "⠋ Thread name | project";
const shortcut = "  ← for agents · ? for shortcuts";

test("C-API-76 native and extended footers verify a writable composer", () => {
  const geometry = { cursorRow: 0, cols: 100 };
  expect(classifyLiveInputComposer([composer, status, shortcut], geometry, false, title)).toBe(
    "known",
  );
  const extended = [composer, status, "  Native context window at 22%", shortcut];
  expect(classifyLiveInputComposer(extended, geometry, false, title)).toBe("extended");
});

test("C-API-76 a dialog or invalid cursor row cannot prove a writable composer", () => {
  const dialog = [composer, status, shortcut, "Would you like to run the following command?"];
  expect(
    classifyLiveInputComposer(dialog, { cursorRow: 0, cols: 100 }, false, title),
  ).toBeUndefined();
  const rows = [composer, status, shortcut];
  expect(
    classifyLiveInputComposer(rows, { cursorRow: -1, cols: 100 }, false, title),
  ).toBeUndefined();
});

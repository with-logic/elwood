/** Live target proof treats a width-wrapped prompt before native work as history (C-API-76). */
import { expect, test } from "vitest";
import { withoutLiveInputHistory } from "../../../src/codex/screen/live-input/history.ts";

const prompt = "› Use the shell to run the probe";
const continuation = "  before replying";
const working = "◦ Working (2s • esc to interrupt)";
const cancelNotice = "✗ You canceled the request to run sleep 18";
const width = prompt.length + 1;

test("the next word must exceed the native width", () => {
  const rows = [prompt, continuation, working];
  const exactWidth = prompt.length + 1 + "before".length + 1;
  expect(withoutLiveInputHistory(rows, exactWidth)).toBe(rows);
  expect(withoutLiveInputHistory(rows, exactWidth - 1)).toEqual(["", "", working]);
});

test("wrapped history is measured in display columns", () => {
  const rows = [`› ${"界".repeat(48)}x`, continuation, working];
  expect(withoutLiveInputHistory(rows, 100)).toEqual(["", "", working]);
});

test.each([
  working,
  "    ▸ Ran sleep 18",
])("only the width-wrapped input above %s is history", (boundary) => {
  const rows = [prompt, continuation, "  and report the result", "", boundary, "  2. No"];
  expect(withoutLiveInputHistory(rows, width)).toEqual(["", "", "", "", boundary, "  2. No"]);
  expect(withoutLiveInputHistory(rows, 200)).toBe(rows);
});

test.each([
  ["an incomplete final prompt", [prompt, continuation]],
  ["an unknown following row", [prompt, continuation, "", "Unknown interaction"]],
  ["a cancellation without its shell result", [prompt, continuation, "", cancelNotice]],
  ["a numbered choice", [prompt, continuation, "  2. No", "", working]],
  ["an Enter instruction", [prompt, continuation, "  Press enter to confirm", "", working]],
  ["a selected numbered prompt", [`› 1. ${prompt.slice(2)}`, continuation, "", working]],
])("retains %s for dialog detection", (_name, rows) => {
  expect(withoutLiveInputHistory(rows, width)).toBe(rows);
});

test("a native cancellation paired with its shell result bounds previously wrapped input", () => {
  const rows = [prompt, continuation, "", cancelNotice, "    ▸ Ran sleep 18 (exit 1)"];
  expect(withoutLiveInputHistory(rows, width)).toEqual(["", "", "", ...rows.slice(3)]);
});

test("retains native activity rows between two completed wrapped prompts", () => {
  const rows = [prompt, continuation, working, prompt, continuation, "    ▸ Ran sleep 18"];
  expect(withoutLiveInputHistory(rows, width)).toEqual([
    "",
    "",
    working,
    "",
    "",
    "    ▸ Ran sleep 18",
  ]);
});

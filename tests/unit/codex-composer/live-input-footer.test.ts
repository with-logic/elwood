/** Only a grounded Codex footer can supply live input evidence (C-API-76). */
import { expect, test } from "vitest";
import { liveInputFooter } from "../../../src/codex/screen/live-input/footer.ts";

const status = "  GPT-6-Luna low · /project";
const hint = "  ← for agents · ? for shortcuts";
const title = "⠋ Run shell probe | project";

test.each([
  "  tab to queue message",
  "  tab to queue message · esc to interrupt",
])("%s belongs to staged input", (hint) => {
  const rows = [status, hint];
  expect(liveInputFooter(rows, 100, false, title)).toBeUndefined();
  expect(liveInputFooter(rows, 100, true, title)).toEqual({ core: [status], extended: false });
});

test("recognizes the live title alone or with a bounded informational extension", () => {
  expect(liveInputFooter([status, "  · Run shell probe"], 100, false, title)).toEqual({
    core: [status],
    extended: false,
  });
  expect(
    liveInputFooter(
      [status, "  New native footer field", "", "  · Run shell probe", hint],
      100,
      false,
      title,
    ),
  ).toEqual({ core: [status], extended: true });
  expect(liveInputFooter([status, hint, "  New informational suffix"], 100, false, title)).toEqual({
    core: [status, hint],
    extended: true,
  });
});

test("a working title permits a title preview before Codex sets the thread name", () => {
  const preview = "  · Run the shell tool befo…";
  expect(liveInputFooter([status, preview, hint], 100, false, "⠋ project")).toEqual({
    core: [status],
    extended: true,
  });
  expect(liveInputFooter([status, preview], 100, false, "⠋ project")).toBeUndefined();
  expect(liveInputFooter([status, preview, hint], 100, false, "project")).toBeUndefined();
  expect(
    liveInputFooter([status, "  New informational suffix", hint], 100, false, "project"),
  ).toBeUndefined();
});

test("a working title does not turn misplaced directory rows or control text into footer evidence", () => {
  expect(liveInputFooter([status, "  · /wrong-width/", hint], 100, false, title)).toBeUndefined();
  expect(
    liveInputFooter([status, hint, "  Press Enter to continue"], 100, false, title),
  ).toBeUndefined();
});

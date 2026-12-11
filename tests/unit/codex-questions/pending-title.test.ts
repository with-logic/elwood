/** A partial Codex repaint cannot consume a question whose title prefixes its neighbor (PRD §5.10). */
import { expect, test, vi } from "vitest";
import { PendingSubmissions } from "../../../src/codex/questions/pending-submissions.ts";
import { harness } from "./adapter-helpers.ts";
import { call, event, setup } from "./candidate-helpers.ts";
import { editorFrame } from "./editor-fixtures.ts";
import { captured, frame, records } from "./helpers.ts";
import { queuedCall } from "./native-adapter-fixtures.ts";

const source = captured("async-after-first.txt").text;
const start = source.lastIndexOf("• Working");
const item = source.indexOf("  ↳ > ", start);
const answer = source.slice(
  source.indexOf("\n", item),
  source.lastIndexOf("• Queued follow-up inputs"),
);
const beforeTitle = `${source.slice(start, item)}  ↳ > `;
const badge = captured("async-badge.txt").text;
const remaining = badge
  .slice(badge.lastIndexOf("• Queued follow-up inputs"))
  .replace("? 2 questions", "? 1 question");

function twoQuestions() {
  const h = harness();
  h.observe(queuedCall("short", "Q"));
  h.observe(queuedCall("long", "Question"));
  return h;
}

test.each([
  ["a still-visible queued badge beside an incomplete title", `Q\n${remaining}`],
  ["an answer row under a prefix while the panel is still painting", `Q${answer}`],
])("C-QUESTION-04 %s leaves the shorter question available", (_, partial) => {
  const h = twoQuestions();
  h.adapter.render(frame(beforeTitle + partial));
  h.adapter.render(frame(`${beforeTitle}Question${answer}${remaining}`));
  expect(h.registry.list().map((request) => request.questions[0]?.prompt)).toEqual(["Q"]);
});

test.each([
  ["a short title with a complete panel", "Q", remaining, "Question"],
  ["a long title with its answer before the panel finishes", "Question", "", "Q"],
])("C-QUESTION-04 %s counts toward the matching request", (_, title, panelEnd, available) => {
  const h = twoQuestions();
  // Blocking requests do not participate in queued-title matching.
  h.observe(records("blocking-records.json")[0]);
  h.adapter.render(frame(`${beforeTitle}${title}${answer}${panelEnd}`));
  h.adapter.render(frame(remaining));
  expect(h.registry.list().map((request) => request.questions[0]?.prompt)).toEqual([available]);
});

test("an editor publishes the remaining question when the pending answer rendered before metadata", () => {
  const h = harness();
  const current = editorFrame(captured("async-after-first.txt"), {
    editorLine: "  Type your answer",
    cursorLineBefore: "  ",
    dimmed: true,
  });
  h.adapter.render(current);
  h.observe(records("async-records.json")[1]);
  h.adapter.render(current);
  expect(h.registry.list().map((request) => request.questions[0]?.prompt)).toEqual([
    "ELWOOD_ASYNC_NOTE: What note?",
  ]);
});

const unmatched = frame(`${beforeTitle}First${answer}${remaining}`);

test("an unmatched row disappears with its panel", () => {
  const h = harness();
  h.adapter.render(unmatched);
  h.adapter.render(captured("async-completed.txt"));
  h.observe(queuedCall("new", "First"));
  h.adapter.render(frame(remaining));
  expect(h.registry.list().map((request) => request.questions[0]?.prompt)).toEqual(["First"]);
});

test("old pending pixels cannot consume a question raised after turn end", () => {
  const h = harness();
  h.adapter.render(unmatched);
  h.observe({ payload: { type: "turn_complete" } });
  h.observe(queuedCall("new", "First"));
  h.adapter.render(unmatched);
  expect(h.registry.list().map((request) => request.questions[0]?.prompt)).toEqual(["First"]);
});

test("an incomplete repaint reuses its prefix check until the titles or candidates change", () => {
  const { state } = setup();
  state.observe(event(call({ id: "short", accepted: true, prompt: "Q" })));
  state.observe(event(call({ id: "long", accepted: true, prompt: "Question" })));
  const [short, long] = state.availableAcceptedQueuedCandidates();
  state.markPendingSubmission(long!);
  const reads = vi.spyOn(state.candidates, "values");
  const pending = new PendingSubmissions();
  const redraw = (title: string) =>
    pending.observe(frame(`${beforeTitle}${title}${answer}`), undefined, state, false);

  redraw("Q");
  expect(short!.hasPendingNativeSubmission).toBe(false);
  expect(reads).toHaveBeenCalled();
  reads.mockClear();
  redraw("Q");
  expect(reads).not.toHaveBeenCalled();
  redraw("Qu");
  expect(reads).toHaveBeenCalled();
  redraw("Q");
  state.close(long!.nativeKey, "answered");
  redraw("Q");
  expect(short!.hasPendingNativeSubmission).toBe(true);
});

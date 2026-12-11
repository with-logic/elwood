/** A partial Codex repaint cannot consume a question whose title prefixes its neighbor (PRD §5.10). */
import { expect, test } from "vitest";
import { harness } from "./adapter-helpers.ts";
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

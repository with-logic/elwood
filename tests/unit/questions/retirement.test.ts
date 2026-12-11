/** Claude retirement is native-correlated and safe across reentrant observers (PRD §4). */
import { expect, test } from "vitest";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { definitions, fixture, frame, registry } from "./helpers.ts";
import { composer, nativeHook, nativeQuestions } from "./lifecycle-helpers.ts";

const sessionEnd = {
  ...nativeHook("SessionEnd"),
  kind: "hook" as const,
  hookEventName: "SessionEnd",
  raw: {},
};

test("an unsupported unpublished candidate retires only after native chrome and live composer clearance", () => {
  const requests = registry();
  const adapter = new ClaudeQuestionAdapter(requests);
  adapter.observe(nativeHook());
  adapter.render(frame(fixture("questions").text.replace("2. Blue", "2. Violet")));
  expect(requests.list()).toEqual([]);
  adapter.render(composer());
  expect(adapter.blocksInput()).toBe(false);
});
test("SessionEnd reports actual candidate, physical hold, and registry retirement once", () => {
  const requests = registry();
  const adapter = new ClaudeQuestionAdapter(requests);
  expect(adapter.observe(sessionEnd)).toBe(false);
  adapter.render(fixture("questions"));
  expect(adapter.observe(sessionEnd)).toBe(true);
  expect(adapter.blocksInput()).toBe(false);
  requests.publish("external", "blocking", definitions);
  expect(adapter.observe(sessionEnd)).toBe(true);
  expect(adapter.observe(sessionEnd)).toBe(false);
});
test("a deferred ending preserves unowned registry reservations until SessionEnd", () => {
  const requests = registry();
  const adapter = new ClaudeQuestionAdapter(requests);
  const old = requests.publish("external", "blocking", definitions)!;
  const retired = requests.publish("hidden", "blocking", definitions)!;
  requests.retireUnconfirmed(retired.id);
  const ending = adapter.captureTurnEnd("known-turn");
  ending.startClosing();
  requests.close(old.id, "cancelled");
  const successor = requests.publish("external", "blocking", definitions)!;
  ending.finish();
  expect(requests.find("hidden")).toBe(retired);
  expect(requests.list()).toEqual([successor]);
  adapter.observe(sessionEnd);
  expect(requests.find("hidden")).toBeUndefined();
  expect(requests.list()).toEqual([]);
});
test("a deferred Stop prevents a late frame from publishing its captured candidate", () => {
  const requests = registry();
  const adapter = new ClaudeQuestionAdapter(requests);
  adapter.observe(nativeHook());
  const ending = adapter.captureTurnEnd(undefined);
  ending.startClosing();
  adapter.render(fixture("questions"));
  expect(requests.list()).toEqual([]);
  ending.finish();
  expect(requests.hasPending()).toBe(false);
});
test("replacement close observers can establish a newer candidate without being overwritten", () => {
  const requests = registry();
  const adapter = new ClaudeQuestionAdapter(requests);
  adapter.observe(nativeHook());
  adapter.render(fixture("questions"));
  requests.onEvent((event) => {
    if (event.phase === "closed")
      adapter.observe(nativeHook("PreToolUse", { tool_use_id: "newest" }));
  });
  adapter.observe(
    nativeHook("PreToolUse", {
      tool_input: {
        questions: nativeQuestions.map((question) => ({
          ...question,
          question: `Replacement ${question.question}`,
        })),
      },
    }),
  );
  adapter.render(fixture("questions"));
  const current = requests.list()[0]!;
  expect(requests.keyFor(current.id)).toBe("newest");
  expect(adapter.observe(nativeHook("PostToolUse", { tool_use_id: "replacement" }))).toBe(false);
  expect(requests.get(current.id)).toBe(current);
});
test("registry shutdown during replacement prevents subsequent publication", () => {
  const requests = registry();
  const adapter = new ClaudeQuestionAdapter(requests);
  adapter.observe(nativeHook());
  adapter.render(fixture("questions"));
  requests.onEvent((event) => {
    if (event.phase === "closed") requests.shutdown();
  });
  adapter.observe(
    nativeHook("PreToolUse", {
      tool_input: {
        questions: nativeQuestions.map((question) => ({
          ...question,
          question: `Replacement ${question.question}`,
        })),
      },
    }),
  );
  adapter.render(fixture("questions"));
  expect(requests.list()).toEqual([]);
});
test("answer delegation rejects a changed native stage before any write", async () => {
  const requests = registry();
  const adapter = new ClaudeQuestionAdapter(requests);
  const request = requests.publish("native", "blocking", definitions)!;
  let writes = 0;
  await expect(
    adapter.answer(request, [{ optionIndexes: [0] }, { optionIndexes: [] }], {
      signal: new AbortController().signal,
      frame: () => fixture("features-initial"),
      wait: () => Promise.reject(new Error("unexpected wait")),
      write: () => {
        writes++;
        return Promise.resolve();
      },
    }),
  ).rejects.toMatchObject({ code: "question_answer_failed" });
  expect(writes).toBe(0);
});

/** Each physical Claude answer key needs one live owner for the visible panel (C-QUESTION-03). */
import { afterEach, expect, test, vi } from "vitest";
import { claudeDialogInputGraceMs } from "../../../src/claude/dialog-input-grace.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import * as questionScreen from "../../../src/claude/questions/screen.ts";
import { groupedAnswerFrames } from "./grouped-frame-helpers.ts";
import { fixture, frame, registry } from "./helpers.ts";
import { TestClaudeQuestionHookGate } from "./hook-bridge-helpers.ts";
import { composer, nativeHook, singleQuestionToolInput } from "./lifecycle-helpers.ts";
import { scriptedQuestionIo } from "./scripted-io-helpers.ts";

afterEach(() => vi.useRealTimers());

function setup(grouped = false) {
  vi.useFakeTimers({ toFake: ["performance", "clearTimeout", "setTimeout"] });
  const requests = registry();
  const gate = new TestClaudeQuestionHookGate(new ClaudeQuestionAdapter(requests));
  const original = grouped
    ? nativeHook()
    : nativeHook("PreToolUse", { tool_input: singleQuestionToolInput });
  gate.observe(original);
  gate.resolveHookResult(original.raw, undefined);
  const initial = fixture(grouped ? "questions" : "freeform-questions");
  gate.render(initial);
  vi.advanceTimersByTime(claudeDialogInputGraceMs);
  const [request] = requests.list();
  const rival = nativeHook("PreToolUse", {
    tool_use_id: "other",
    tool_input: original.raw.tool_input,
  });
  return { gate, requests, request: request!, initial, rival };
}

test.each([
  { optionIndex: 0, previousWrites: [] },
  { optionIndex: 1, previousWrites: ["\x1b[B"] },
])("C-QUESTION-03 a rival arriving at dispatch prevents Enter for option $optionIndex", async ({
  optionIndex,
  previousWrites,
}) => {
  const { gate, request, initial, rival } = setup();
  const moved = frame(
    initial.text.replace("❯ 1.", "  1.").replace("  2. Detailed", "❯ 2. Detailed"),
  );
  const { io, writes } = scriptedQuestionIo(initial, [moved], (frame) => gate.render(frame));
  await expect(
    gate.answer(request, [{ optionIndexes: [optionIndex] }], {
      ...io,
      write: (input, matches, onDispatch, effect) => {
        if (input === "\r") gate.observe(rival);
        return io.write(input, matches, onDispatch, effect);
      },
    }),
  ).rejects.toThrow("Native write was not authorized");
  expect(writes).toEqual(previousWrites);
});

test("C-QUESTION-03 a pending hook with unrelated question text permits an unambiguous answer", async () => {
  const { gate, request, initial } = setup();
  gate.observe(nativeHook("PreToolUse", { tool_use_id: "other" }));
  const { io, writes } = scriptedQuestionIo(initial, []);
  await gate.answer(request, [{ optionIndexes: [0] }], io);
  expect(writes).toEqual(["\r"]);
});

test("C-QUESTION-03 multiple candidates can own the final review before its submitting Enter", async () => {
  const { gate, request, initial, rival } = setup(true);
  const frames = groupedAnswerFrames();
  const { io, submits } = scriptedQuestionIo(initial, frames, (frame) => gate.render(frame));
  await expect(
    gate.answer(request, [{ optionIndexes: [1] }, { optionIndexes: [0, 1] }], {
      ...io,
      write: (input, matches, onDispatch, effect) => {
        if (effect === "submits") {
          gate.observe(rival);
        }
        return io.write(input, matches, onDispatch, effect);
      },
    }),
  ).rejects.toThrow("Native write was not authorized");
  expect(submits).toEqual([]);
});

test("idle frames skip candidate parsing and pending rivals count on the next picker paint", () => {
  const { gate, requests, request, initial, rival } = setup();
  gate.observe(rival);
  const parse = vi.spyOn(questionScreen, "parseClaudeQuestionScreen");
  try {
    gate.render(composer());
    expect(parse).not.toHaveBeenCalled();
    gate.render(initial);
    expect(requests.get(request.id)).toBeUndefined();
  } finally {
    parse.mockRestore();
  }
});

function disambiguate({ gate, requests, initial, rival }: ReturnType<typeof setup>) {
  gate.observe(rival);
  gate.render(initial);
  const whileAmbiguous = requests.list();
  gate.observe(
    nativeHook("PostToolUseFailure", { tool_use_id: "other", tool_input: singleQuestionToolInput }),
  );
  gate.resolveHookResult(rival.raw, undefined);
  gate.render(initial);
  return whileAmbiguous;
}

test("C-QUESTION-03 disambiguation reissues an untouched request with a fresh ID", () => {
  const h = setup();
  expect(disambiguate(h)).toEqual([]);
  const [restored] = h.requests.list();
  expect(restored?.questions[0]?.prompt).toBe(h.request.questions[0]?.prompt);
  expect(restored?.id).not.toBe(h.request.id);
  expect(h.requests.get(h.request.id)).toBeUndefined();
});

test("C-QUESTION-03 disambiguation preserves a staged reservation", async () => {
  const h = setup();
  const { io } = scriptedQuestionIo(h.initial, []);
  await expect(h.gate.answer(h.request, [{ optionIndexes: [1] }], io)).rejects.toThrow(
    "Unexpected native wait stage",
  );
  expect(disambiguate(h)).toEqual([]);
  expect(h.requests.list()).toEqual([]);
  expect(h.requests.find("native")).toBe(h.request);
  expect(h.requests.get(h.request.id)).toBeUndefined();
});

test("C-QUESTION-03 a close observer can disambiguate a panel before the outer render finishes", () => {
  const { gate, requests, request, initial, rival } = setup();
  gate.observe(rival);
  gate.resolveHookResult(rival.raw, undefined);
  requests.onEvent((event) => {
    if (event.phase === "closed" && event.request === request) {
      gate.observe(
        nativeHook("PostToolUseFailure", {
          tool_use_id: "other",
          tool_input: singleQuestionToolInput,
        }),
      );
      gate.render(frame(initial.text));
    }
  });
  gate.render(initial);
  const [current] = requests.list();
  expect(current?.questions[0]?.prompt).toBe(request.questions[0]?.prompt);
  expect(current?.id).not.toBe(request.id);
});

test("C-QUESTION-03 conflicting metadata under a reserved tool ID blocks the remaining keys", async () => {
  const { gate, initial, request } = setup(true);
  const { io, writes } = scriptedQuestionIo(initial, groupedAnswerFrames(), (frame) =>
    gate.render(frame),
  );
  const { raw } = nativeHook();
  const replacement = nativeHook("PreToolUse", {
    tool_input: {
      questions: raw.tool_input.questions.map((q, index) =>
        index ? { ...q, question: "New second question" } : q,
      ),
    },
  });
  await expect(
    gate.answer(request, [{ optionIndexes: [1] }, { optionIndexes: [0, 1] }], {
      ...io,
      write: (input, matches, onDispatch, effect) => {
        if (writes.length === 1) {
          gate.observe(replacement);
          gate.resolveHookResult(replacement.raw, undefined);
        }
        return io.write(input, matches, onDispatch, effect);
      },
    }),
  ).rejects.toThrow("Native write was not authorized");
  expect(writes).toEqual(["\x1b[B"]);
});

test("C-QUESTION-03 dispatch inspects only the answered layout after unrelated hooks arrive", async () => {
  const { gate, request, initial } = setup();
  const other = nativeHook("PreToolUse", { tool_use_id: "other" });
  gate.observe(other);
  gate.observe(other); // Duplicate delivery cannot add another unresolved outcome.
  gate.observe(nativeHook("PreToolUse", { tool_use_id: "third" }));
  const parse = vi.spyOn(questionScreen, "parseClaudeQuestionScreen");
  try {
    const { io, writes } = scriptedQuestionIo(initial, []);
    await gate.answer(request, [{ optionIndexes: [0] }], io);
    expect(writes).toEqual(["\r"]);
    expect(parse.mock.calls.length).toBeGreaterThan(0);
    expect(parse.mock.calls.every(([, questions]) => questions === request.questions)).toBe(true);
  } finally {
    parse.mockRestore();
  }
});

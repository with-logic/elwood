/** Reentrant successor questions survive earlier hook outcomes and deferred Stop (PRD §5.10). */

import { expect, test, vi } from "vitest";
import { claudeDialogInputGraceMs } from "../../../src/claude/dialog-input-grace.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { fixture, registry } from "./helpers.ts";
import { TestClaudeQuestionHookGate } from "./hook-bridge-helpers.ts";
import { ownershipHarness, transcriptResult } from "./hook-transcript-helpers.ts";
import { nativeHook, singleQuestionToolInput } from "./lifecycle-helpers.ts";
import { scriptedQuestionIo } from "./scripted-io-helpers.ts";

test.each([
  false,
  true,
])("a late denial cannot retire a successor raised by native cancellation, deferred Stop=%s", (deferredStop) => {
  const { gate, requests, events, allow } = ownershipHarness();
  const first = nativeHook("PreToolUse", { prompt_id: "turn" });
  allow(first);
  gate.render(fixture("questions"));
  const [original] = requests.list();
  expect(original).toBeDefined();
  const pending = nativeHook("PermissionRequest", { prompt_id: "turn" });
  gate.observe(pending);
  requests.onEvent((event) => {
    if (event.phase !== "closed" || event.request !== original) return;
    allow(nativeHook("PreToolUse", { prompt_id: "turn", tool_input: singleQuestionToolInput }));
    gate.render(fixture("freeform-questions"));
  });
  const ending = deferredStop ? gate.captureTurnEnd("turn") : undefined;
  ending?.startClosing();
  expect(gate.observe(transcriptResult("native", "turn"))).toBe(true);
  const [successor] = requests.list();
  expect(successor?.questions[0]?.prompt).toBe(singleQuestionToolInput.questions[0]!.question);
  gate.resolveHookResult(pending.raw, { behavior: "deny" });
  ending?.finish();
  expect(gate.observe(nativeHook("PostToolUse", { prompt_id: "turn" }))).toBe(false);
  expect(gate.observe(transcriptResult("native"))).toBe(false);
  expect(requests.list()).toEqual([successor]);
  expect(
    gate.observe(
      nativeHook("PostToolUse", { prompt_id: "turn", tool_input: singleQuestionToolInput }),
    ),
  ).toBe(true);
  expect(events.filter((event) => event.phase === "closed")).toEqual([
    expect.objectContaining({ request: original, reason: "cancelled" }),
    expect.objectContaining({ request: successor, reason: "answered" }),
  ]);
});

test("an identical successor that opens before a deferred Stop finishes survives old outcomes", () => {
  const { gate, requests, allow } = ownershipHarness();
  const identity = { prompt_id: "same-turn", tool_use_id: "same-tool" };
  allow(nativeHook("PreToolUse", identity));
  gate.render(fixture("questions"));
  const [original] = requests.list();
  expect(original).toBeDefined();
  const pending = nativeHook("PermissionRequest", identity);
  gate.observe(pending);
  const ending = gate.captureTurnEnd("same-turn");
  ending.startClosing();
  allow(nativeHook("PreToolUse", identity));
  expect(gate.observe(transcriptResult("same-tool", "same-turn"))).toBe(false);
  gate.observe(nativeHook("PostToolUse", identity));
  gate.resolveHookResult(pending.raw, { behavior: "deny" });
  ending.finish();
  gate.render(fixture("questions"));
  const [successor] = requests.list();
  expect(successor?.questions[0]?.prompt).toBe("Which test color?");
  expect(successor?.id).not.toBe(original?.id);
});

test("C-QUESTION-03 a deferred Stop blocks the next answer key while the old panel remains visible", async () => {
  const { gate, requests, allow } = ownershipHarness();
  const initial = fixture("freeform-questions");
  vi.useFakeTimers({ toFake: ["performance"] });
  try {
    allow(nativeHook("PreToolUse", { prompt_id: "turn", tool_input: singleQuestionToolInput }));
    gate.render(initial);
    vi.advanceTimersByTime(claudeDialogInputGraceMs);
    const [request] = requests.list();
    const ending = gate.captureTurnEnd("turn");
    const { io, writes } = scriptedQuestionIo(initial, []);
    await expect(
      gate.answer(request!, [{ optionIndexes: [0] }], {
        ...io,
        write: (input, matches, onDispatch, effect) => {
          ending.startClosing();
          return io.write(input, matches, onDispatch, effect);
        },
      }),
    ).rejects.toThrow("Native write was not authorized");
    expect(writes).toEqual([]);
    ending.finish();
  } finally {
    vi.useRealTimers();
  }
});

test("C-QUESTION-06 a Stop scanning a caller-withdrawn question does not raise another hook hold", () => {
  const { gate, requests } = ownershipHarness();
  const request = nativeHook("PermissionRequest", { prompt_id: "turn" });
  gate.observe(request);
  gate.resolveHookResult(request.raw, { behavior: "deny" });
  expect(gate.hasHookHold).toBe(false);
  const ending = gate.captureTurnEnd("turn");
  ending.startClosing();
  expect(gate.observe(transcriptResult("native", "turn"))).toBe(true);
  expect(gate.hasHookHold).toBe(false);
  expect(requests.list()).toEqual([]);
  ending.finish();
});

test("C-QUESTION-06 SessionEnd from the blocked observer prevents the interrupted hook from creating a candidate", () => {
  const requests = registry();
  const edges: boolean[] = [];
  const gate: TestClaudeQuestionHookGate = new TestClaudeQuestionHookGate(
    new ClaudeQuestionAdapter(requests),
    undefined,
    (held) => {
      edges.push(held);
      if (held) gate.observe({ ...nativeHook("SessionEnd"), hookEventName: "SessionEnd" });
    },
  );
  const hook = nativeHook("PermissionRequest");
  gate.observe(hook);
  gate.resolveHookResult(hook.raw, undefined);
  expect(edges).toEqual([true, false]);
  expect(gate.blocksInput()).toBe(false);
  gate.render(fixture("questions"));
  expect(requests.list()).toEqual([]);
});

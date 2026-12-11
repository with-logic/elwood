/** Reentrant successor questions survive earlier hook outcomes and deferred Stop (PRD §5.10). */

import { expect, test } from "vitest";
import { fixture } from "./helpers.ts";
import { ownershipHarness, transcriptResult } from "./hook-transcript-helpers.ts";
import { nativeHook, singleQuestionToolInput } from "./lifecycle-helpers.ts";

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

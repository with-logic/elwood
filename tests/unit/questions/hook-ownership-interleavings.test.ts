/** A pending Claude decision owns only the question generation observed at entry (PRD §5.10). */
import { expect, test } from "vitest";
import {
  questionHookByteLimit,
  questionHookEntryLimit,
} from "../../../src/claude/questions/hook-budget.ts";
import {
  ClaudeQuestionHookGate,
  type QuestionHookSettlement,
} from "../../../src/claude/questions/hook-decisions.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { fixture, registry } from "./helpers.ts";
import { TestClaudeQuestionHookGate } from "./hook-bridge-helpers.ts";
import { composer, nativeHook, singleQuestionToolInput } from "./lifecycle-helpers.ts";

function setup() {
  const requests = registry();
  const adapter = new ClaudeQuestionAdapter(requests);
  const gate = new TestClaudeQuestionHookGate(adapter);
  function allow(event: ReturnType<typeof nativeHook>) {
    gate.observe(event);
    gate.resolveHookResult(event.raw, undefined);
  }
  return { adapter, gate, requests, allow };
}

test("a missing prompt ID cannot assign rewritten metadata to either generation sharing a tool ID", () => {
  const { gate, requests, allow } = setup();
  const first = { tool_use_id: "same", prompt_id: "first-turn" };
  const second = { tool_use_id: "same", prompt_id: "second-turn" };
  allow(nativeHook("PreToolUse", first));
  gate.render(fixture("questions"));
  const [original] = requests.list();
  expect(original).toBeDefined();
  allow(nativeHook("PreToolUse", second));
  const unassigned = nativeHook("PermissionRequest", {
    tool_use_id: "same",
    tool_input: singleQuestionToolInput,
  });
  gate.observe(unassigned);
  gate.resolveHookResult(unassigned.raw, { behavior: "deny" });
  expect(gate.observe(nativeHook("PostToolUse", { tool_use_id: "same" }))).toBe(false);
  expect(gate.observe(nativeHook("PostToolUse", second))).toBe(true);
  gate.render(fixture("questions"));
  expect(requests.list()).toEqual([original]);
  expect(gate.observe(nativeHook("PostToolUse", first))).toBe(true);
  expect(requests.list()).toEqual([]);
});

test("an ambiguity close listener can replace another candidate before retirement reaches it", () => {
  const { gate, requests, allow } = setup();
  allow(nativeHook("PreToolUse", { tool_use_id: "first" }));
  gate.render(fixture("questions"));
  const [first] = requests.list();
  expect(first).toBeDefined();
  allow(nativeHook("PreToolUse", { tool_use_id: "second" }));
  requests.onEvent((event) => {
    if (event.phase !== "closed" || event.request !== first) return;
    gate.observe(nativeHook("PostToolUse", { tool_use_id: "second" }));
    allow(nativeHook("PreToolUse", { tool_use_id: "second", tool_input: singleQuestionToolInput }));
    gate.render(fixture("freeform-questions"));
  });
  gate.render(fixture("questions"));
  const [replacement] = requests.list();
  expect(replacement && requests.keyFor(replacement.id)).toBe("second");
  expect(replacement?.questions[0]?.prompt).toBe(singleQuestionToolInput.questions[0]!.question);
});

test("two anonymous permission calls with identical input do not acquire each other’s authority", () => {
  const { gate, requests, allow } = setup();
  const anonymous = () => nativeHook("PermissionRequest", { tool_use_id: undefined });
  allow(anonymous());
  gate.render(fixture("questions"));
  const [first] = requests.list();
  expect(first).toBeDefined();
  allow(anonymous());
  gate.render(fixture("questions"));
  expect(requests.list()).toEqual([]);
  expect(gate.observe(nativeHook("PostToolUse", { tool_use_id: undefined }))).toBe(false);
});

const sameTurn = { prompt_id: "one-turn", transcript_path: "/same-transcript" };
const identified = { ...sameTurn, tool_use_id: "identified" };
const anonymous = { ...sameTurn, tool_use_id: undefined };
test.each([
  ["PreToolUse", "PermissionRequest", identified, anonymous, { behavior: "deny" }],
  ["PreToolUse", "PermissionRequest", anonymous, identified, { behavior: "deny" }],
  ["PermissionRequest", "PreToolUse", identified, anonymous, { permissionDecision: "deny" }],
  ["PermissionRequest", "PreToolUse", anonymous, identified, { permissionDecision: "deny" }],
] as const)("an ID-less decision for two matching %s calls withholds both until %s settles, first=%j", (opening, complement, first, second, denial) => {
  const { adapter, gate, requests, allow } = setup();
  allow(nativeHook(opening, first));
  const endOfFirst = gate.captureTurnEnd(sameTurn.prompt_id);
  allow(nativeHook(opening, second));
  const possibleOwners = [...adapter.hooks.candidates.values()];
  const ambiguous = nativeHook(complement, anonymous);
  gate.observe(ambiguous);
  expect(possibleOwners.map((candidate) => candidate.pendingHooks)).toEqual([1, 1]);
  expect(adapter.hooks.candidates.size).toBe(2);
  gate.render(fixture("questions"));
  expect(requests.list()).toEqual([]);
  endOfFirst.finish();
  gate.resolveHookResult(ambiguous.raw, denial);
  gate.render(fixture("questions"));
  expect(requests.list()).toHaveLength(1);
  expect(requests.keyFor(requests.list()[0]!.id)).toBe(possibleOwners[1]!.nativeKey);
});

test("simultaneous pending and candidate overflow closes once and rejects reentrant metadata", () => {
  const { gate, adapter, requests, allow } = setup();
  const first = nativeHook("PreToolUse", { tool_use_id: "0" });
  allow(first);
  gate.render(fixture("questions"));
  expect(requests.list()).toHaveLength(1);
  let closes = 0;
  requests.onEvent((event) => {
    if (event.phase !== "closed") return;
    closes++;
    // A synchronous observer can receive native metadata as the registry is being withdrawn.
    expect(adapter.observe(nativeHook("PreToolUse", { tool_use_id: "callback" }))).toBe(false);
  });
  for (let i = 0; i <= questionHookEntryLimit; i++) {
    gate.observe(nativeHook("PreToolUse", { tool_use_id: String(i) }));
  }
  expect(closes).toBe(1);
  expect(requests.list()).toEqual([]);
  expect(gate.blocksInput()).toBe(true);
});

test("an overflow observer can settle the current hook before binding registration finishes", () => {
  const { gate, requests, allow } = setup();
  allow(nativeHook());
  gate.render(fixture("questions"));
  const overflow = nativeHook("PreToolUse", { tool_use_id: "x".repeat(questionHookByteLimit) });
  requests.onEvent((event) => {
    if (event.phase === "closed") gate.resolveHookResult(overflow.raw, undefined);
  });
  gate.observe(overflow);
  gate.render(composer());
  gate.resolveHookResult(overflow.raw, undefined);
  const fresh = nativeHook("PreToolUse", { tool_use_id: "next" });
  gate.observe(fresh);
  gate.observe(nativeHook("PostToolUse", { tool_use_id: "next" }));
  expect(gate.blocksInput()).toBe(true);
  gate.resolveHookResult(fresh.raw, undefined);
  expect(gate.blocksInput()).toBe(false);
});

test("only admitted bindings occupy the gate while many overflow invocations still hold input", () => {
  const gate = new ClaudeQuestionHookGate(new ClaudeQuestionAdapter(registry()));
  const settlements: QuestionHookSettlement[] = [];
  const register = (settle: QuestionHookSettlement) => settlements.push(settle);
  const count = 4 * questionHookEntryLimit;
  for (let index = 0; index < count; index++) {
    const event = nativeHook();
    gate.withInvocation(event.raw, register, () => {
      gate.observe({ ...event, raw: { ...event.raw } });
      gate.observe(event);
      gate.observe({ ...event });
    });
  }
  expect(settlements).toHaveLength(count);
  // The gate owns only admitted references. Excess settlement callbacks live in the bridge.
  const bindings = Reflect.get(Reflect.get(gate, "pending"), "bindings");
  expect(bindings.size).toBe(questionHookEntryLimit);
  gate.render(composer());
  const last = settlements.pop()!;
  for (const settle of settlements) {
    settle(undefined);
    settle(undefined);
  }
  expect(bindings.size).toBe(0);
  expect(gate.blocksInput()).toBe(true);
  last(undefined);
  expect(gate.blocksInput()).toBe(false);
});

test("overflow releases on a fresh live empty composer after Escape without a Stop", () => {
  const h = setup();
  h.allow(nativeHook("PreToolUse", { tool_use_id: "old" }));
  h.gate.render(fixture("questions"));
  h.allow(nativeHook("PermissionRequest", { tool_use_id: "x".repeat(questionHookByteLimit) }));
  h.gate.observe(nativeHook("PostToolUseFailure", { tool_use_id: "old" }));
  h.gate.render({ ...composer(), cursorVisible: false });
  expect(h.gate.blocksInput()).toBe(true);
  h.gate.render(composer());
  expect(h.requests.list()).toEqual([]);
  expect(h.gate.blocksInput()).toBe(false);
  h.allow(nativeHook("PreToolUse", { tool_use_id: "new" }));
  h.gate.render(fixture("questions"));
  expect(h.requests.list()).toHaveLength(1);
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

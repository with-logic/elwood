/** Exercise Claude's question-ownership capacity through the ordinary caller hook gate (PRD §5.10). */
import { expect, test } from "vitest";
import {
  questionHookByteLimit,
  questionHookEntryLimit,
} from "../../../src/claude/questions/hook-budget.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { fixture, frame, registry } from "./helpers.ts";
import { TestClaudeQuestionHookGate } from "./hook-bridge-helpers.ts";
import { composer, nativeHook, nativeQuestions } from "./lifecycle-helpers.ts";

function setup(onOverflow?: () => void) {
  const requests = registry();
  const gate = new TestClaudeQuestionHookGate(
    new ClaudeQuestionAdapter(requests, undefined, onOverflow),
  );
  function allow(event: ReturnType<typeof nativeHook>) {
    gate.observe(event);
    gate.resolveHookResult(event.raw, undefined);
  }
  function fresh(id: string) {
    allow(nativeHook("PreToolUse", { tool_use_id: id }));
    gate.render(fixture("questions"));
  }
  return { requests, gate, allow, fresh };
}

const expectedRecovery = {
  afterOverflow: { count: 0, held: true },
  afterBlockedStop: { count: 0, held: true },
  heldAfterSessionEnd: false,
  nextQuestionKeys: ["new-turn"],
};

function recover({ requests, gate, fresh }: ReturnType<typeof setup>) {
  gate.render(frame("Claude is working"));
  const afterOverflow = { count: requests.list().length, held: gate.blocksInput() };
  const stop = { ...nativeHook("Stop"), kind: "hook_result", hookEventName: "Stop" } as const;
  gate.observe({ ...stop, raw: { result: { decision: "block" } } });
  fresh("still-held");
  const count = requests.list().length;
  gate.render(frame("Claude is working"));
  const afterBlockedStop = { count, held: gate.blocksInput() };
  gate.observe({ ...nativeHook("SessionEnd"), hookEventName: "SessionEnd" });
  const heldAfterSessionEnd = gate.blocksInput();
  fresh("new-turn");
  const nextQuestionKeys = requests.list().map((request) => requests.keyFor(request.id));
  return { afterOverflow, afterBlockedStop, heldAfterSessionEnd, nextQuestionKeys };
}

test("too many distinct tool calls withdraw the visible question until SessionEnd", () => {
  const h = setup();
  h.fresh("visible");
  const original = h.requests.list()[0]!;
  for (let i = 1; i < questionHookEntryLimit; i++)
    h.allow(nativeHook("PreToolUse", { tool_use_id: String(i) }));
  expect(h.requests.get(original.id)).toBe(original);
  h.allow(nativeHook("PreToolUse", { tool_use_id: "overflow" }));
  expect(h.requests.list()).toEqual([]);
  expect(recover(h)).toEqual(expectedRecovery);
});

test("pending count ignores duplicate raw identities and counts distinct undecided invocations", () => {
  let reports = 0;
  const h = setup(() => reports++);
  const shared = nativeHook();
  for (let i = 0; i <= questionHookEntryLimit; i++) h.gate.observe({ ...shared });
  h.gate.resolveHookResult(shared.raw, undefined);
  h.gate.render(fixture("questions"));
  const original = h.requests.list()[0]!;
  expect(original).toBeDefined();
  const pending = Array.from({ length: questionHookEntryLimit }, () => nativeHook());
  for (const event of pending) h.gate.observe(event);
  expect(h.requests.get(original.id)).toBe(original);
  // Settling one invocation makes exactly one slot available.
  h.gate.resolveHookResult(pending[0]!.raw, undefined);
  h.gate.observe(nativeHook());
  expect(h.requests.get(original.id)).toBe(original);
  h.gate.observe(nativeHook());
  expect(h.requests.list()).toEqual([]);
  h.gate.observe(nativeHook());
  expect(reports).toBe(1);
  expect(recover(h)).toEqual(expectedRecovery);
});

test("ID-less permission mirrors reach the pending byte ceiling before the entry ceiling", () => {
  const h = setup();
  h.fresh("visible");
  const [original] = h.requests.list();
  expect(original).toBeDefined();
  for (let i = 1; i < questionHookEntryLimit; i++)
    h.allow(nativeHook("PreToolUse", { tool_use_id: String(i) }));
  // Each unresolved mirror references all 256 candidates, at 32 estimated bytes per reference.
  const mirrorCountAtByteLimit = questionHookByteLimit / (questionHookEntryLimit * 32);
  expect(mirrorCountAtByteLimit + 1).toBeLessThan(questionHookEntryLimit);
  for (let i = 0; i < mirrorCountAtByteLimit; i++)
    h.gate.observe(nativeHook("PermissionRequest", { tool_use_id: undefined }));
  expect(h.requests.list()).toEqual([]);
  expect(h.requests.find("visible")).toBe(original);
  h.gate.observe(nativeHook("PermissionRequest", { tool_use_id: undefined }));
  expect(h.requests.find("visible")).toBeUndefined();
  expect(recover(h)).toEqual(expectedRecovery);
});

test("two heavy candidates exhaust the shared byte limit below the entry limit", () => {
  const h = setup();
  h.fresh("visible");
  const original = h.requests.list()[0]!;
  const heavyQuestion = {
    ...nativeQuestions[0]!,
    options: [{ label: "Large", description: "x".repeat(questionHookByteLimit / 4) }],
  };
  const tool_input = { questions: [heavyQuestion] };
  h.allow(nativeHook("PreToolUse", { tool_use_id: "one", tool_input }));
  expect(h.requests.get(original.id)).toBe(original);
  h.allow(nativeHook("PreToolUse", { tool_use_id: "two", tool_input }));
  expect(h.requests.list()).toEqual([]);
  expect(recover(h)).toEqual(expectedRecovery);
});

test("an identified hook arriving after an anonymous permission charges its newly learned ID", () => {
  const h = setup();
  h.allow(nativeHook("PermissionRequest", { tool_use_id: undefined }));
  h.gate.render(fixture("questions"));
  expect(h.requests.list()).toHaveLength(1);
  h.allow(nativeHook("PreToolUse", { tool_use_id: "x".repeat(questionHookByteLimit) }));
  expect(h.requests.list()).toEqual([]);
  expect(recover(h)).toEqual(expectedRecovery);
});

test("replacing and completing heavy candidates returns their byte and count reservations", () => {
  const h = setup();
  const description = "x".repeat(questionHookByteLimit / 4);
  const fields = (i: number) => ({
    tool_input: {
      questions: [{ ...nativeQuestions[0]!, options: [{ label: String(i), description }] }],
    },
  });
  for (let i = 0; i <= questionHookEntryLimit; i++) h.allow(nativeHook("PreToolUse", fields(i)));
  // A reused tool ID requires the latest native definition to prove which call completed.
  expect(h.gate.observe(nativeHook("PostToolUse", fields(questionHookEntryLimit)))).toBe(true);
  h.gate.render(composer());
  expect(h.gate.blocksInput()).toBe(false);
  h.fresh("after-replacements");
  expect(h.requests.list().map((request) => h.requests.keyFor(request.id))).toEqual([
    "after-replacements",
  ]);
});

function pendingOverflow(gate: TestClaudeQuestionHookGate) {
  const admitted = Array.from({ length: questionHookEntryLimit }, () => nativeHook());
  for (const event of admitted) gate.observe(event);
  const trigger = nativeHook();
  const subsequent = nativeHook();
  gate.observe(trigger);
  gate.observe(subsequent);
  // An activity wrapper can repeat an invocation without acquiring a second hold.
  gate.observe({ ...trigger });
  gate.observe({ ...subsequent });
  gate.render(composer());
  for (const event of admitted) gate.resolveHookResult(event.raw, undefined);
  return { trigger, subsequent };
}

test.each([
  "trigger",
  "subsequent",
] as const)("the unresolved %s hook holds ordinary input after overflow and a fresh empty composer", (last) => {
  const { gate, requests } = setup();
  const pending = pendingOverflow(gate);
  const first = last === "trigger" ? pending.subsequent : pending.trigger;
  gate.resolveHookResult(first.raw, undefined);
  gate.resolveHookResult(first.raw, undefined);
  gate.resolveHookResult({ ...pending[last].raw }, undefined);
  expect(requests.list()).toEqual([]);
  expect(gate.blocksInput()).toBe(true);
  gate.resolveHookResult(pending[last].raw, undefined);
  expect(gate.blocksInput()).toBe(false);
});

test("an unattributed ending preserves overflow holds and SessionEnd invalidates late outcomes", () => {
  const { gate } = setup();
  const stale = pendingOverflow(gate);
  const stop = { ...nativeHook("Stop"), kind: "hook_result", hookEventName: "Stop" } as const;
  gate.observe({ ...stop, raw: { result: { decision: "block" } } });
  gate.captureTurnEnd("unrelated").finish();
  expect(gate.blocksInput()).toBe(true);
  gate.observe({ ...nativeHook("SessionEnd"), hookEventName: "SessionEnd" });
  expect(gate.blocksInput()).toBe(false);
  const current = pendingOverflow(gate);
  gate.resolveHookResult(stale.trigger.raw, undefined);
  gate.resolveHookResult(stale.subsequent.raw, undefined);
  gate.resolveHookResult(current.trigger.raw, undefined);
  expect(gate.blocksInput()).toBe(true);
  gate.resolveHookResult(current.subsequent.raw, undefined);
  expect(gate.blocksInput()).toBe(false);
});

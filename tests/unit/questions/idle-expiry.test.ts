/** Missing Claude question endings close only the candidates owned by the idle deadline (PRD §5.10). */
import { expect, test, vi } from "vitest";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { QuestionObserverFailure } from "../../../src/core/questions/notification-errors.ts";
import { fixture, frame, registry } from "./helpers.ts";
import { TestClaudeQuestionHookGate } from "./hook-bridge-helpers.ts";
import { nativeHook, nativeQuestions } from "./lifecycle-helpers.ts";

function setup() {
  const requests = registry();
  const recovery = { invalidate: vi.fn(), refresh: vi.fn() };
  const gate = new TestClaudeQuestionHookGate(new ClaudeQuestionAdapter(requests), recovery);
  function observe(key: string, prefix: string) {
    const hook = nativeHook("PreToolUse", {
      tool_use_id: key,
      tool_input: {
        questions: nativeQuestions.map((q) => ({ ...q, question: prefix + q.question })),
      },
    });
    gate.observe(hook);
    gate.resolveHookResult(hook.raw, undefined);
  }
  const paint = (prefix: string) =>
    frame(fixture("questions").text.replaceAll("Which test color?", `${prefix}Which test color?`));
  return { gate, requests, recovery, observe, paint };
}

test("C-QUESTION-03 idle expiry requires a settled hook and a live candidate", () => {
  const { gate, recovery } = setup();
  const expired = vi.fn();
  gate.expireIdleQuestions(expired, () => true);
  const hook = nativeHook();
  gate.observe(hook);
  expect(recovery.invalidate).toHaveBeenCalledOnce();
  gate.render(fixture("questions"));
  expect(recovery.refresh).toHaveBeenLastCalledWith(false);
  gate.expireIdleQuestions(expired, () => true);
  expect(expired).not.toHaveBeenCalled();
  expect(gate.blocksInput()).toBe(true);

  gate.resolveHookResult(hook.raw, undefined);
  expect(recovery.refresh).toHaveBeenLastCalledWith(true);
  gate.render(frame("unrecognized screen"));
  gate.expireIdleQuestions(expired, () => true);
  expect(expired).toHaveBeenCalledOnce();
  expect(gate.blocksInput()).toBe(false);
});

test("C-QUESTION-03 an owned Stop removes only its pending hook from idle recovery", () => {
  const { gate, recovery } = setup();
  const old = nativeHook("PermissionRequest", { tool_use_id: "old", prompt_id: "earlier" });
  const remaining = nativeHook("PermissionRequest", { tool_use_id: "other", prompt_id: "later" });
  gate.observe(old);
  gate.observe(remaining);
  gate.resolveHookResult(remaining.raw, undefined);
  expect(recovery.refresh).toHaveBeenLastCalledWith(false);
  recovery.refresh.mockClear();
  gate.captureTurnEnd("earlier").finish();
  expect(recovery.refresh).toHaveBeenCalledExactlyOnceWith(true);
  gate.captureTurnEnd("later").finish();
  expect(recovery.refresh).toHaveBeenLastCalledWith(false);
});

test("C-QUESTION-03 a reentrant close observer can replace a later candidate during idle expiry", () => {
  const { gate, requests, observe, paint } = setup();
  observe("one", "First ");
  gate.render(paint("First "));
  observe("two", "Second ");
  gate.render(paint("Second "));
  const [first, second] = requests.list();
  expect(first).toBeDefined();
  expect(second).toBeDefined();
  const closed = vi.fn();
  requests.onClose((id, reason, byElwood) => {
    closed(id, reason, byElwood);
    if (id === first!.id) {
      observe("two", "Replacement ");
      throw new Error("fixture observer failed");
    }
  });
  const expired = vi.fn();
  expect(() => gate.expireIdleQuestions(expired, () => true)).toThrow(QuestionObserverFailure);
  expect(closed.mock.calls).toEqual([
    [first!.id, "unavailable", true],
    [second!.id, "unavailable", true],
  ]);
  expect(expired).toHaveBeenCalledOnce();
  gate.render(paint("Replacement "));
  expect(requests.list()[0]?.questions[0]?.prompt).toBe("Replacement Which test color?");
});

test("C-QUESTION-03 recovery refresh survives a throwing render or hook-settlement observer", () => {
  const { gate, requests, recovery } = setup();
  const hook = nativeHook();
  gate.observe(hook);
  gate.resolveHookResult(hook.raw, undefined);
  requests.onEvent(() => {
    throw new Error("observer failed");
  });
  recovery.refresh.mockClear();
  expect(() => gate.render(fixture("questions"))).toThrow(QuestionObserverFailure);
  expect(recovery.refresh).toHaveBeenCalledExactlyOnceWith(true);
  const mirror = nativeHook("PermissionRequest");
  gate.observe(mirror);
  recovery.refresh.mockClear();
  expect(() => gate.resolveHookResult(mirror.raw, { behavior: "deny" })).toThrow(
    QuestionObserverFailure,
  );
  expect(recovery.refresh).toHaveBeenCalledExactlyOnceWith(true);
});

test.each([
  "new hook",
  "caller input",
])("C-QUESTION-03 %s during expiry protects the remaining candidate", (event) => {
  const { gate, requests, observe, paint } = setup();
  observe("one", "First ");
  gate.render(paint("First "));
  observe("two", "Second ");
  gate.render(paint("Second "));
  const [first, second] = requests.list();
  let idle = true;
  requests.onClose((id) => {
    if (id !== first!.id) return;
    if (event === "new hook") observe("two", "Second ");
    else idle = false;
  });
  gate.expireIdleQuestions(vi.fn(), () => idle);
  expect(requests.list()).toEqual([second]);
});

test("C-QUESTION-03 a prior-turn settlement cannot arm recovery while a new caller still owns input", () => {
  const { gate, requests, recovery } = setup();
  const old = nativeHook("PermissionRequest", { prompt_id: "old" });
  gate.observe(old);
  gate.captureTurnEnd("old").finish();
  const successor = nativeHook("PermissionRequest", { prompt_id: "new" });
  gate.observe(successor);
  gate.render(fixture("questions"));
  recovery.refresh.mockClear();
  gate.resolveHookResult(old.raw, { behavior: "deny" });
  const expired = vi.fn();
  gate.expireIdleQuestions(expired, () => true);
  expect(recovery.refresh).not.toHaveBeenCalledWith(true);
  expect(expired).not.toHaveBeenCalled();
  expect(gate.blocksInput()).toBe(true);
  expect(requests.list()).toEqual([]);
  gate.resolveHookResult(successor.raw, undefined);
  gate.render(fixture("questions"));
  expect(requests.list()).toHaveLength(1);
});

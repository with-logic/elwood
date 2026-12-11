/** Native turn cutoffs preserve the exact owners of Claude questions and overflow (PRD §5.10). */
import { expect, test } from "vitest";
import { ClaudeQuestionHooks } from "../../../src/claude/questions/hook-store.ts";
import { closingFromStop } from "../../../src/claude/questions/stop-closure.ts";
import { QuestionNotificationErrors } from "../../../src/core/questions/notification-errors.ts";
import { registry } from "./helpers.ts";
import { nativeHook } from "./lifecycle-helpers.ts";

function setup() {
  let generation = 0;
  let activePromptId: string | undefined;
  const store = new ClaudeQuestionHooks(registry(), new QuestionNotificationErrors(), undefined, {
    activePromptId: () => activePromptId,
    captureSubmissionGeneration: () => {
      const current = generation;
      return () => generation === current;
    },
  });
  const ask = (promptId: string) =>
    store.beginHook(nativeHook("PreToolUse", { prompt_id: promptId }).raw, undefined).created!;
  const end = (promptId?: string) =>
    store.turns.capture(store.candidates, promptId, (candidate) => store.remove(candidate));
  return {
    store,
    ask,
    end,
    submit: () => generation++,
    setActivePrompt: (promptId: string) => {
      activePromptId = promptId;
    },
  };
}

test("an identified ending can own an old hook without claiming a new physical generation", () => {
  const { store, ask, end, submit } = setup();
  const old = ask("old");
  const oldHook = store.turns.captureHookOwner("old");
  store.remove(old);
  submit();
  const replacement = ask("new");
  const ending = end("old");
  expect(ending.owns(old)).toBe(false);
  expect(ending.ownsHookOwner(oldHook)).toBe(true);
  expect(ending.owns(replacement)).toBe(false);
  expect(ending.isCurrent()).toBe(false);
  ending.finish();
  expect([...store.candidates.values()]).toEqual([replacement]);
});

test("accepted overlapping captures mark only their exact old question", () => {
  const { store, ask, end } = setup();
  const old = ask("turn");
  const first = end("turn");
  const second = end("turn");
  expect(closingFromStop.has(old)).toBe(false);
  const releaseFirst = first.startClosing();
  const releaseSecond = second.startClosing();
  releaseFirst();
  releaseFirst();
  expect(closingFromStop.has(old)).toBe(true);
  const replacement = ask("turn");
  expect(second.owns(replacement)).toBe(false);
  expect(closingFromStop.has(replacement)).toBe(false);
  second.finish();
  releaseSecond();
  expect(closingFromStop.has(old)).toBe(false);
  expect([...store.candidates.values()]).toEqual([replacement]);
});

test("only the captured overflow epoch can be cleared by its ending", () => {
  const { store, ask, end } = setup();
  ask("turn");
  const owner = store.turns.captureHookOwner("turn");
  store.overflow(owner);
  const owns = end("turn").ownsHookOwner;
  const stale = store.captureOverflow(owns);
  store.noteOverflowOwner(owner);
  stale();
  expect(store.overflowed).toBe(true);
  store.captureOverflow(owns)();
  expect(store.overflowed).toBe(false);
});

test("an ending cannot release overflow containing discarded metadata from another turn", () => {
  const { store, ask, end, submit } = setup();
  ask("old");
  submit();
  const current = store.turns.captureHookOwner("new");
  store.overflow(current);
  store.captureOverflow(end("new").ownsHookOwner)();
  store.captureOverflow(end("old").ownsHookOwner)();
  expect(store.overflowed).toBe(true);
});

test("a later skipped hook from another turn makes an existing overflow unowned", () => {
  const { store, end, submit } = setup();
  const previous = store.turns.captureHookOwner("old");
  store.noteOverflowOwner(previous);
  expect(store.overflowed).toBe(false);
  store.overflow(previous);
  submit();
  const next = store.turns.captureHookOwner("new");
  store.noteOverflowOwner(next);
  store.captureOverflow(end("old").ownsHookOwner)();
  store.captureOverflow(end("new").ownsHookOwner)();
  expect(store.overflowed).toBe(true);
});

test("an anonymous ending cannot claim a question outside the active native prompt", () => {
  const { store, ask, end, setActivePrompt } = setup();
  const question = ask("question-turn");
  setActivePrompt("different-active-turn");
  const ending = end();
  expect(ending.owns(question)).toBe(false);
  expect(ending.isCurrent()).toBe(false);
  ending.finish();
  expect([...store.candidates.values()]).toEqual([question]);
});

test("an anonymous ending needs provenance for a hook outside its captured candidates", () => {
  const { store, end } = setup();
  const unknown = { promptId: undefined, isSubmissionGenerationCurrent: undefined };
  const physical = store.turns.captureHookOwner(undefined);
  const captured = end();
  expect(captured.ownsHookOwner(unknown)).toBe(false);
  expect(captured.ownsHookOwner(physical)).toBe(true);
});

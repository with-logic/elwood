/** Turn-ending cutoffs release only the pending Claude caller hooks they can identify (§5.10). */
import { expect, test, vi } from "vitest";
import { createCandidate } from "../../../src/claude/questions/candidate.ts";
import { questionHookEntryLimit } from "../../../src/claude/questions/hook-budget.ts";
import { PendingQuestionHooks } from "../../../src/claude/questions/pending-hooks.ts";
import { nativeQuestions } from "./lifecycle-helpers.ts";

const generation = () => true;
const owner = (promptId: string) => ({ promptId, isSubmissionGenerationCurrent: generation });
const candidate = (id: string) =>
  createCandidate(id, nativeQuestions, undefined, {
    ...owner(id),
    oversizedPromptDigest: undefined,
  });

test("a bounded overflow group excludes later calls from the same turn", () => {
  const pending = new PendingQuestionHooks();
  const first = pending.begin(owner("A"));
  const second = pending.begin(owner("A"));
  const ending = pending.capture(
    () => false,
    (call) => call.promptId === "A",
  );
  expect(ending.coversAll()).toBe(true);
  const successor = pending.begin(owner("A"));
  pending.settle(second);
  expect(ending.coversAll()).toBe(false);
  const release = vi.fn();
  ending.finish(release);
  ending.finish(release);
  expect(release).not.toHaveBeenCalled();
  expect(pending.count).toBe(1);
  expect(pending.active(first)).toBe(false);
  expect(pending.active(successor)).toBe(true);
  pending.settle(successor);
  expect(ending.coversAll()).toBe(true);
});

test("when all owner slots are occupied, a new invocation holds until its exact settlement", () => {
  const pending = new PendingQuestionHooks();
  for (let i = 0; i < questionHookEntryLimit; i++) pending.begin(owner(String(i)));
  const unindexed = pending.begin(owner("beyond the limit"));
  const ending = pending.capture(
    () => true,
    () => true,
  );
  expect(ending.coversAll()).toBe(false);
  ending.finish(vi.fn());
  expect(pending.count).toBe(1);
  expect(pending.active(unindexed)).toBe(true);
  pending.settle(unindexed);
  expect(pending.count).toBe(0);
});

test("a partially captured binding for two turns holds despite the raw hook's prompt ID", () => {
  const pending = new PendingQuestionHooks();
  const a = candidate("A");
  const b = candidate("B");
  const call = pending.begin(a);
  expect(pending.bind(call, [a, b], a)).toBe(true);
  const release = vi.fn();
  const old = pending.capture(
    (target) => target === a,
    (turn) => turn.promptId === "A",
  );
  expect(old.coversAll()).toBe(false);
  old.finish(release);
  expect(release).not.toHaveBeenCalled();
  expect(pending.active(call)).toBe(true);
  const both = pending.capture(
    () => true,
    () => false,
  );
  expect(both.coversAll()).toBe(true);
  both.finish(release);
  expect(release).toHaveBeenCalledTimes(1);
  expect(pending.count).toBe(0);
});

test("an exact retained turn can prove a binding after the candidate reference is gone", () => {
  const pending = new PendingQuestionHooks();
  const a = candidate("A");
  const call = pending.begin(a);
  expect(pending.bind(call, [a], a)).toBe(true);
  const ref = vi.spyOn(WeakRef.prototype, "deref").mockReturnValue(undefined);
  try {
    const unknown = pending.capture(
      () => true,
      () => false,
    );
    expect(unknown.coversAll()).toBe(false);
    const current = pending.capture(
      () => false,
      (turn) => turn.promptId === "A",
    );
    current.finish(vi.fn());
    expect(pending.count).toBe(0);
  } finally {
    ref.mockRestore();
  }
});

test("a caller-only binding has a turn cutoff even without a visible candidate", () => {
  const pending = new PendingQuestionHooks();
  const a = owner("A");
  const call = pending.begin(a);
  expect(pending.bind(call, [], a)).toBe(true);
  const ending = pending.capture(
    () => false,
    (turn) => turn.promptId === "A",
  );
  expect(ending.coversAll()).toBe(true);
  pending.settle(call);
  ending.finish(vi.fn());
  expect(pending.count).toBe(0);
});

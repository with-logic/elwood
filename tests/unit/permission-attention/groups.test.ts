/** Keep private permission ownership and freshness scoped to outstanding requests (C-ATTN-02). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { harness } from "../../helpers/permission-attention-state.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("C-ATTN-02 a completed private key stops constraining another group's ending", () => {
  const { tracker, session, emit } = harness<symbol>("private");
  const first = Date.now();
  const group = Symbol();
  tracker.begin("first", { preTool: true, group })(true);
  vi.advanceTimersByTime(1);
  const later = tracker.begin("later", { preTool: true, group: Symbol() });
  expect(tracker.acceptsEndingAt(first)).toBe(false);
  later(true);
  expect(tracker.acceptsEndingAt(first)).toBe(false);
  tracker.complete("later", "hook", Date.now());
  expect(tracker.acceptsEndingAt(first)).toBe(true);
  expect([...tracker.groups()]).toEqual([group]);
  expect(tracker.holdsInput).toBe(true);
  tracker.complete("first", "hook", Date.now());
  expect(tracker.tracksTurnEnd).toBe(false);
  tracker.end("transcript", true, "rollout_turn_ended");
  expect(session.status).toBe("running");
  expect(emit).not.toHaveBeenCalled();
});

test("C-ATTN-02 only a fresh completion for the same group releases the key", () => {
  const { tracker } = harness<symbol>("private");
  const group = Symbol();
  tracker.begin("tool", { preTool: true, group })(true);
  const matches = (owner: symbol | undefined) => owner === group;
  tracker.complete("tool", "transcript", Date.now() - 1, matches);
  tracker.complete("tool", "transcript", Date.now(), (owner) => owner !== group);
  expect(tracker.holdsInput).toBe(true);
  tracker.complete("tool", "transcript", Date.now(), matches);
  expect(tracker.holdsInput).toBe(false);
});

test("C-ATTN-02 completion checks the owner of the specified key while another is held", () => {
  const { tracker } = harness<symbol>("private");
  const older = Symbol();
  const newer = Symbol();
  tracker.begin("first", { preTool: true, group: older })(true);
  tracker.begin("second", { preTool: true, group: newer })(true);
  tracker.complete("first", "transcript", Date.now(), (owner) => owner === newer);
  expect([...tracker.groups()]).toEqual([older, newer]);
  tracker.complete("first", "transcript", Date.now(), (owner) => owner === older);
  expect([...tracker.groups()]).toEqual([newer]);
  expect(tracker.holdsInput).toBe(true);
  tracker.complete("second", "transcript", Date.now(), (owner) => owner === newer);
  expect(tracker.holdsInput).toBe(false);
});

test("C-ATTN-02 group membership follows pending, decided and discarded requests", () => {
  const { tracker } = harness<symbol>("private");
  const first = Symbol();
  const second = Symbol();
  const decide = tracker.begin("first", { preTool: true, group: first });
  const late = tracker.begin("second", { preTool: true, group: second });
  expect([...tracker.groups()]).toEqual([first, second]);
  decide(false);
  expect([...tracker.groups()]).toEqual([second]);
  tracker.discard();
  late(true);
  expect([...tracker.groups()]).toEqual([]);
  expect(tracker.holdsInput).toBe(false);
});

test("C-ATTN-02 an unkeyed hold keeps the latest timestamp and only a shared owner", () => {
  const { tracker } = harness<symbol>("private");
  const group = Symbol();
  const earlier = tracker.begin(undefined, { preTool: true, group });
  vi.advanceTimersByTime(1);
  tracker.begin(undefined, { preTool: true, group })(true);
  expect([...tracker.groups()]).toEqual([group, group]);
  earlier(true);
  expect([...tracker.groups()]).toEqual([group]);
  expect(tracker.acceptsEndingAt(Date.now() - 1)).toBe(false);
  expect(tracker.acceptsEndingAt(Date.now())).toBe(true);
  tracker.begin(undefined, { preTool: true, group: Symbol() })(true);
  tracker.begin(undefined, { preTool: true, group })(true);
  expect([...tracker.groups()]).toEqual([undefined]);
  expect(tracker.holdsInput).toBe(true);
  tracker.discard();
  expect([...tracker.groups()]).toEqual([]);
});

test.each([
  "public",
  "private",
] as const)("C-ATTN-02 ungrouped %s requests keep their turn timestamp after completion", (visibility) => {
  const { tracker } = harness(visibility);
  tracker.begin("tool", { preTool: true })(true);
  tracker.complete("tool", "hook", Date.now());
  expect(tracker.tracksTurnEnd).toBe(true);
  expect(tracker.acceptsEndingAt(Date.now() - 1)).toBe(false);
  expect(tracker.acceptsEndingAt(Date.now())).toBe(true);
});

test("C-ATTN-02 published attention still needs a fresh ending after grouped completion", () => {
  const { tracker, session } = harness<symbol>();
  tracker.begin("tool", { preTool: true, group: Symbol() })(true);
  expect(session.status).toBe("blocked");
  tracker.complete("tool", "hook", Date.now());
  expect(session.status).toBe("running");
  expect(tracker.acceptsEndingAt(Date.now() - 1)).toBe(false);
  tracker.end("transcript", true, "rollout_turn_ended");
  expect(session.status).toBe("ready");
});

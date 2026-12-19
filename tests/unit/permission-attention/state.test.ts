/** Native permission ownership and clearance independently of adapter hooks (C-ATTN-01/02). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { harness } from "../../helpers/permission-attention-state.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("C-ATTN-01 only undecided requests publish, and a closing session ignores a late reply", () => {
  const { session, tracker, emit } = harness();
  tracker.begin(undefined)(false);
  const finish = tracker.begin("one", { preTool: true });
  expect(tracker.holdsInput).toBe(true);
  session.closing.abort();
  finish(true);
  finish(true);
  expect(tracker.holdsInput).toBe(false);
  expect(emit).not.toHaveBeenCalled();
});

test("C-ATTN-02 unkeyed replies share one published hold until their turn ends", () => {
  const { session, tracker, emit } = harness();
  const late = tracker.begin(undefined, { preTool: true });
  for (let index = 0; index < 100; index++) {
    vi.advanceTimersByTime(1);
    tracker.begin(undefined, { preTool: true })(true);
  }

  expect(tracker["requestsByInvocation"].get(undefined)?.size).toBe(1);
  expect(tracker.holdsInput).toBe(true);
  expect(session.status).toBe("blocked");
  expect(emit).toHaveBeenCalledTimes(1);
  expect(tracker.acceptsEndingAt(Date.now() - 1)).toBe(false);
  expect(tracker.acceptsEndingAt(Date.now())).toBe(true);
  tracker.end("hook", false);
  const next = tracker.begin(undefined, { preTool: true });
  late(true);
  expect(session.status).toBe("running");
  next(false);
  expect(tracker.holdsInput).toBe(false);
});

test("C-ATTN-02 only a fresh completion with an unambiguous key clears attention", () => {
  const { session, tracker, emit } = harness();
  const time = Date.now();
  vi.advanceTimersByTime(1);
  const duplicate = tracker.begin("tool");
  const publish = tracker.begin("tool", { preTool: true });
  publish(true);
  publish(false);
  expect(emit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ source: "hook", label: "approval" }),
  );
  tracker.complete(undefined, "transcript", Date.now());
  tracker.complete("other", "transcript", Date.now());
  tracker.complete("tool", "transcript", Date.now());
  expect(session.status).toBe("blocked");
  duplicate(false);
  tracker.complete("tool", "transcript", time);
  expect(session.status).toBe("blocked");
  tracker.complete("tool", "transcript", Date.now());
  expect(session.status).toBe("running");
  expect(tracker.holdsInput).toBe(false);
});

test("C-ATTN-02 clear a private receipt and preserve any native screen gate", () => {
  const { session, tracker, screen } = harness();
  screen();
  tracker.begin("before", { preTool: true });
  tracker.complete("before", "hook", Date.now());
  expect(tracker.holdsInput).toBe(false);
  tracker.begin("one")(true);
  tracker.begin("two")(true);
  tracker.complete("two", "hook", Date.now());
  expect(session.status).toBe("blocked");
  screen({}, true);
  tracker.complete("one", "hook", Date.now());
  expect(tracker.holdsInput).toBe(false);
  expect(session.inputBlocking).toBe(true);
  expect(session.status).toBe("blocked");
  screen({ composer_visible: true });
  expect(session.status).toBe("ready");
});

test("C-ATTN-02 owning turn evidence must follow pending requests and their submission", () => {
  const { tracker, generation } = harness();
  const earlier = Date.now();
  expect(tracker.tracksTurnEnd).toBe(false);
  expect(tracker.acceptsEndingAt(earlier)).toBe(false);
  vi.advanceTimersByTime(1);
  const finish = tracker.begin("one", { preTool: true });
  expect(tracker.tracksTurnEnd).toBe(true);
  expect(tracker.acceptsEndingAt(earlier)).toBe(false);
  expect(tracker.acceptsEndingAt(Date.now())).toBe(true);
  finish(true);
  expect(tracker.acceptsEndingAt(earlier)).toBe(false);
  generation.submitted();
  expect(tracker.acceptsEndingAt(Date.now())).toBe(false);
});

test("C-ATTN-02 ledger-bound requests recheck ownership after arbitration", () => {
  const { session, tracker, generation, emit } = harness();
  let current = true;
  const ownsInvocation = () => current;
  const settle = tracker.begin("tool", { preTool: true, ownsInvocation });
  generation.submitted();
  current = false;
  settle(true);
  expect(emit).not.toHaveBeenCalled();
  expect(tracker.holdsInput).toBe(true);

  current = true; // A failed forwarding can return the same owner to the head of the ledger.
  settle(true);
  expect(session.status).toBe("blocked");
  tracker.complete("tool", "transcript", Date.now());
  expect(session.status).toBe("running");
});

test("C-ATTN-02 a verified tool completion cannot retire a superseded submission's hold", () => {
  const { tracker, session, generation } = harness();
  tracker.begin("tool")(true);
  generation.submitted();
  tracker.complete("tool", "transcript", Date.now());
  expect(tracker.holdsInput).toBe(true);
  expect(session.status).toBe("blocked");
});

test("C-ATTN-02 a native completion followed by its owning rollout ending returns to ready", () => {
  const { session, tracker } = harness();
  tracker.begin("tool")(true);
  tracker.complete("tool", "transcript", Date.now());
  expect(tracker.tracksTurnEnd).toBe(true);
  tracker.end("transcript", true, "rollout_turn_ended");
  expect(session.status).toBe("ready");
  expect(tracker.tracksTurnEnd).toBe(false);
});

test("C-ATTN-02 an accepted hook ending removes every request and ignores their late decisions", () => {
  const { session, tracker } = harness();
  tracker.begin("tool")(true);
  const pending = tracker.begin("pending");
  tracker.end("hook", false);
  pending(true);
  expect(session.status).toBe("running");
  expect(tracker.holdsInput).toBe(false);
  tracker.end("transcript", true, "rollout_turn_ended");
  expect(session.status).toBe("running");
});

test("C-ATTN-02 a closed session cannot clear published attention", () => {
  const { session, tracker } = harness();
  tracker.begin("tool")(true);
  session.closing.abort();
  tracker.complete("tool", "hook", Date.now());
  tracker.end("hook", false);
  expect(session.status).toBe("blocked");
});

test("C-ATTN-02 an idle owning hook ending returns a published approval to ready", () => {
  const { session, tracker } = harness();
  tracker.begin("tool")(true);
  tracker.end("hook", true);
  expect(session.status).toBe("ready");
  expect(tracker.holdsInput).toBe(false);
});

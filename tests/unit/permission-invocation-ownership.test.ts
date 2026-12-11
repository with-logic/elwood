/** Concurrent native requests and deferred rollout endings share the owning turn (C-ATTN-01/02). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  approvalHarness,
  base,
  bash,
  end,
  item,
  prompt,
  record,
} from "../helpers/codex-approval-lifecycle.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("a duplicated invocation key stays ambiguous until caller arbitration releases one owner", () => {
  const { tracker, request, session, attention, append } = approvalHarness();
  tracker.hook(prompt);
  const deferred = request("shared");
  const published = request("shared");
  published(undefined);
  published(undefined);
  append(item("shared"));
  expect(session.status).toBe("blocked");
  deferred({ behavior: "allow" });
  expect(attention.holdsInput).toBe(true);
  append(item("shared"));
  expect(session.status).toBe("running");
  expect(attention.holdsInput).toBe(false);
});

test.each([
  "new approval",
  "new turn",
  "changed thread",
  "new submission",
] as const)("a %s during public delivery invalidates a deferred rollout turn ending", (change) => {
  const { tracker, request, session, switchThread, stopCompletion } = approvalHarness();
  tracker.hook(prompt);
  request("a")(undefined);
  let finish!: () => void;
  tracker.record(base.transcript_path, record(end), (callback) => {
    finish = callback;
  });
  if (change === "new approval") request("b")(undefined);
  if (change === "new turn") {
    tracker.hook({ ...prompt, turn_id: "next" });
    tracker.hook({
      ...bash,
      turn_id: "next",
      hook_event_name: "PermissionRequest",
      tool_use_id: "b",
    })!(undefined);
  }
  if (change === "changed thread") switchThread();
  if (change === "new submission") stopCompletion.submitted();
  finish();
  expect(session.status).toBe("blocked");
});

test("an older turn-end record cannot release the private hold of a later pending request", () => {
  const { tracker, attention, request, append } = approvalHarness();
  tracker.hook(prompt);
  const now = Date.now();
  vi.advanceTimersByTime(1);
  request("a");
  append(end, now);
  expect(attention.holdsInput).toBe(true);
  append(end);
  expect(attention.holdsInput).toBe(false);
});

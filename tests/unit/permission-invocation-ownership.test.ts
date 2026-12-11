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

test("C-ATTN-02 a reused invocation key stays ambiguous until the owning turn ends", () => {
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
  expect(session.status).toBe("blocked");
  expect(attention.holdsInput).toBe(true);
  append(end);
  expect(session.status).toBe("ready");
  expect(attention.holdsInput).toBe(false);
});

type Interleaving = (harness: ReturnType<typeof approvalHarness>) => void;
test.each([
  ["new approval", ({ request }) => request("b")(undefined)],
  [
    "new turn",
    ({ tracker }) => {
      tracker.hook({ ...prompt, turn_id: "next" });
      tracker.hook({
        ...bash,
        turn_id: "next",
        hook_event_name: "PermissionRequest",
        tool_use_id: "b",
      })!(undefined);
    },
  ],
  ["changed thread", ({ switchThread }) => switchThread()],
  ["new submission", ({ stopCompletion }) => stopCompletion.submitted()],
] satisfies [
  string,
  Interleaving,
][])("C-ATTN-02 a %s during public delivery invalidates a deferred rollout turn ending", (_name, interleave) => {
  const harness = approvalHarness();
  const { tracker, request, session } = harness;
  tracker.hook(prompt);
  request("a")(undefined);
  const finish = tracker.record(base.transcript_path, record(end))!;
  interleave(harness);
  finish();
  expect(session.status).toBe("blocked");
});

test("C-ATTN-02 an older turn-end record cannot release the private hold of a later pending request", () => {
  const { tracker, attention, request, append } = approvalHarness();
  tracker.hook(prompt);
  const beforeRequestMs = Date.now();
  vi.advanceTimersByTime(1);
  request("a");
  append(end, beforeRequestMs);
  expect(attention.holdsInput).toBe(true);
  append(end);
  expect(attention.holdsInput).toBe(false);
});

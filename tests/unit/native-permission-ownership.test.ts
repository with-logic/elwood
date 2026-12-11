/** One painted permission belongs to one native request, even across a delayed clear (C-ATTN-01). */
import { expect, test, vi } from "vitest";
import type { HookObservation } from "../../src/core/hook-observation.ts";
import { NativePermissionRequests } from "../../src/core/native-permission.ts";
import { captureEndingSubmission, observePermissionHook } from "../../src/core/permission-hook.ts";

function harness() {
  const changed = vi.fn();
  const requests = new NativePermissionRequests(() => "session", changed);
  const hook = (name: string, id?: string, prompt = "turn") =>
    requests.beginHook("claude", {
      hook_event_name: name,
      session_id: "session",
      transcript_path: "path",
      prompt_id: prompt,
      tool_name: "Bash",
      tool_input: { command: "date" },
      tool_use_id: id,
    });
  hook("UserPromptSubmit");
  return { changed, requests, hook };
}
test("C-ATTN-01 a replacement permission survives a previous, empty, or ambiguous menu's clearance", () => {
  const h = harness();
  const empty = h.requests.captureScreenOwner();
  h.hook("PermissionRequest", "a")!(undefined, true);
  const first = h.requests.captureScreenOwner();
  h.hook("PermissionRequest", "b")!(undefined, true);
  const ambiguous = h.requests.captureScreenOwner();
  expect(first()).toBe(false);
  h.hook("PostToolUse", "a");
  expect(first()).toBe(false);
  expect(empty()).toBe(false);
  expect(ambiguous()).toBe(false);
  expect(h.changed.mock.calls).toEqual([[true, "hook"]]);
  expect(h.requests.captureScreenOwner()()).toBe(true);
  expect(first()).toBe(true);
});
test("C-ATTN-01 repeated tool IDs cannot release the next permission in the same native turn", () => {
  const h = harness();
  h.hook("PreToolUse", "same");
  h.hook("PermissionRequest", "same")!(undefined, true);
  h.hook("PostToolUse", "same");
  h.hook("PreToolUse", "same");
  h.hook("PermissionRequest", "same")!(undefined, true);
  h.hook("PostToolUse", "same");
  expect(h.changed.mock.calls).toEqual([
    [true, "hook"],
    [false, "hook"],
    [true, "hook"],
  ]);
  h.hook("Stop")!(undefined, true);
  expect(h.changed.mock.calls.at(-1)).toEqual([false, "hook", false]);
});
test("C-ATTN-01 same-ID submission invalidates a late permission result and preserves a published one", () => {
  const h = harness();
  const first = h.hook("PermissionRequest", "one")!;
  h.hook("PermissionRequest", "two")!(undefined, true);
  h.hook("UserPromptSubmit");
  first(undefined, true);
  h.hook("PostToolUse", "two");
  expect(h.changed.mock.calls).toEqual([
    [true, "hook"],
    [false, "hook"],
  ]);
});
test("C-ATTN-01 a known session may start another native tool turn after its previous turn ended", () => {
  const h = harness();
  h.hook("StopFailure")!(undefined, true);
  h.hook("PreToolUse", "old");
  expect(h.hook("PermissionRequest", "old")).toBeUndefined();
  h.hook("PreToolUse", "next-tool", "next-turn");
  h.hook("PermissionRequest", undefined, "next-turn")!(undefined, true);
  h.hook("PostToolUse", "next-tool", "next-turn");
  expect(h.changed.mock.calls).toEqual([
    [true, "hook"],
    [false, "hook"],
  ]);
});
test("C-ATTN-01 only an accepted Stop on the same physical submission clears to running", () => {
  const h = harness();
  h.hook("PermissionRequest", "tool")!(undefined, true);
  const run = (_phase: string, op: () => void) => op();
  const observation = { run } as HookObservation;
  const event = {
    hook_event_name: "Stop",
    session_id: "session",
    transcript_path: "path",
    prompt_id: "turn",
  };
  const stop = observePermissionHook(h.requests, "claude", event, observation);
  const current = vi.fn(() => false);
  const completion = { captureSubmissionGeneration: () => current };
  expect(captureEndingSubmission("PermissionRequest", completion)).toBeUndefined();
  expect(captureEndingSubmission("Stop", undefined)).toBeUndefined();
  stop(undefined, captureEndingSubmission("Stop", completion));
  expect(h.changed).toHaveBeenCalledTimes(1);
  current.mockReturnValue(true);
  stop(undefined, captureEndingSubmission("StopFailure", completion));
  expect(h.changed.mock.calls.at(-1)).toEqual([false, "hook", false]);
  observePermissionHook(undefined, "claude", event, observation)(undefined);
  observePermissionHook(h.requests, "claude", event, observation)(undefined);
  h.hook("UserPromptSubmit", undefined, "next");
  observePermissionHook(
    h.requests,
    "claude",
    { ...event, prompt_id: "next" },
    observation,
  )(undefined);
});

test("C-ATTN-01 holds ergonomic input while the permission handler has an outstanding decision", () => {
  const h = harness();
  expect(h.requests.holdsInput).toBe(false);
  h.hook("PreToolUse");
  const decide = h.hook("PermissionRequest", "tool")!;
  expect(h.requests.holdsInput).toBe(true);
  decide({ behavior: "deny" }, true);
  expect(h.requests.holdsInput).toBe(false);
  expect(h.changed).not.toHaveBeenCalled();
});

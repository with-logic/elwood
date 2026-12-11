/** Same-turn reuse of a Codex invocation ID makes late native completion ambiguous (C-ATTN-02). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { approvalHarness, bash, end, item, prompt } from "../helpers/codex-approval-lifecycle.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test.each([
  "hook",
  "rollout",
] as const)("a late %s completion cannot release a reused approval", (source) => {
  const { tracker, request, append, session, attention } = approvalHarness();
  const invocation = { ...bash, tool_use_id: "shared" };
  const pre = { ...invocation, hook_event_name: "PreToolUse" } as const;
  const post = { ...invocation, hook_event_name: "PostToolUse" } as const;
  tracker.hook(prompt);
  tracker.hook(pre);
  request("shared")(undefined);
  expect(session.status).toBe("blocked");
  if (source === "hook") tracker.hook(post);
  else append(item("shared"));
  expect(session.status).toBe("running");
  expect(attention.holdsInput).toBe(false);

  vi.advanceTimersByTime(1);
  tracker.hook(pre);
  const second = request("shared");
  // The replay arrives after the new hold, so receipt time cannot disambiguate it.
  if (source === "hook") tracker.hook(post);
  else append(item("shared"));
  expect(attention.holdsInput).toBe(true);
  second(undefined);
  expect(session.status).toBe("blocked");
  append(end);
  expect(attention.holdsInput).toBe(false);
  expect(session.status).toBe("ready");
});

test("an id-less inferred request and an explicit reused ID cannot share a late completion", () => {
  const { tracker, request, attention, session, append } = approvalHarness();
  tracker.hook(prompt);
  const first = request("shared");
  const second = tracker.hook({
    ...bash,
    hook_event_name: "PermissionRequest",
    tool_use_id: "shared",
  })!;
  first({ behavior: "allow" });
  second(undefined);
  append(item("shared"));
  expect(session.status).toBe("blocked");
  expect(attention.holdsInput).toBe(true);
  append(end);
  expect(attention.holdsInput).toBe(false);
});

test("a completed call without an approval still makes a later use of that key ambiguous", () => {
  const { tracker, request, attention, append } = approvalHarness();
  tracker.hook(prompt);
  append(item("old"));
  request("old")(undefined);
  append(item("old"));
  expect(attention.holdsInput).toBe(true);
  append(end);
  expect(attention.holdsInput).toBe(false);
});

test("untracked invocations after the turn history fills require an owning ending", () => {
  const { tracker, request, attention, append } = approvalHarness();
  tracker.hook(prompt);
  for (let i = 0; i < 256; i++)
    tracker.hook({ ...bash, hook_event_name: "PreToolUse", tool_use_id: String(i) });
  request("outside")(undefined);
  append(item("outside"));
  expect(attention.holdsInput).toBe(true);
  append(end);
  expect(attention.holdsInput).toBe(false);
});

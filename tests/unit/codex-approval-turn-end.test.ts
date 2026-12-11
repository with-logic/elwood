/** Codex can commit tool completion and turn-aborted rows in a single live scan (C-ATTN-02). */
import { expect, test } from "vitest";
import {
  approvalHarness,
  bash,
  end,
  item,
  prompt,
  stop,
} from "../helpers/codex-approval-lifecycle.ts";

test("C-ATTN-02 a pending Stop cannot retire a newer request in the same native turn", () => {
  const { tracker, session } = approvalHarness();
  tracker.hook(prompt);
  const delayed = tracker.hook(stop)!;
  tracker.hook({ ...bash, hook_event_name: "PermissionRequest" })!(undefined);
  delayed(undefined);
  expect(session.status).toBe("blocked");
  tracker.hook({ ...prompt, transcript_path: "/elsewhere" });
  tracker.hook(stop)!(undefined);
  expect(session.status).toBe("running");
});

test("C-ATTN-02 a rollout end after completion cannot settle a later physical submission", () => {
  const { request, tracker, append, session, stopCompletion } = approvalHarness();
  tracker.hook(prompt);
  request("a")!(undefined);
  append(item("a"));
  expect(session.status).toBe("running");
  stopCompletion.submitted();
  append({ type: "turn_aborted", turn_id: "t" });
  expect(session.status).toBe("running");
});

test("C-ATTN-02 an owning ending retires a pending decision before it can publish", () => {
  const { tracker, request, append, session, attention } = approvalHarness();
  tracker.hook(prompt);
  const decide = request("a")!;
  append({ type: "turn_aborted", turn_id: "t" });
  decide(undefined);
  expect(attention.holdsInput).toBe(false);
  expect(session.status).toBe("running");
});

test("C-ATTN-02 a verified rollout ending preserves the owning Stop's native boundary", () => {
  const { tracker, request, append, session } = approvalHarness();
  tracker.hook(prompt);
  request("a")(undefined);
  const stopSettlement = tracker.hook(stop)!;
  append(end);
  expect(session.status).toBe("ready");
  expect(stopSettlement(undefined)).toBe(true);
});

test("C-ATTN-02 a newer prompt invalidates a Stop even after its rollout ending", () => {
  const { tracker, request, append } = approvalHarness();
  tracker.hook(prompt);
  request("a")(undefined);
  const stopSettlement = tracker.hook(stop)!;
  append(end);
  tracker.hook({ ...prompt, turn_id: "new" });
  expect(stopSettlement(undefined)).toBe(false);
});

test.each([
  "completed",
  "failed",
] as const)("C-ATTN-02 a matching %s command clears the approval", (status) => {
  const { tracker, request, append, session } = approvalHarness();
  tracker.hook(prompt);
  request("a")(undefined);
  append(item("a", status));
  expect(session.status).toBe("running");
});

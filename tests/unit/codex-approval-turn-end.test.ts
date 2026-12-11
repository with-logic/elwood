/** Codex can commit tool completion and turn-aborted rows in a single live scan (C-ATTN-02). */
import { expect, test } from "vitest";
import { approvalHarness, bash, item, prompt, stop } from "../helpers/codex-approval-lifecycle.ts";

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

test("an owning ending retires a pending decision before it can publish", () => {
  const { tracker, request, append, session, attention } = approvalHarness();
  tracker.hook(prompt);
  const decide = request("a")!;
  append({ type: "turn_aborted", turn_id: "t" });
  decide(undefined);
  expect(attention.holdsInput).toBe(false);
  expect(session.status).toBe("running");
});

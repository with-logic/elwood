/** A fresh committed Codex input can recover a missed submit hook (C-API-81). */
import { appendFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { paste } from "./backstop-harness.ts";
import { dispatchStop, ptys } from "./helpers.ts";
import { appendRecord } from "./turn-commit-harness.ts";
import {
  composer,
  startWorkingSession,
  capturedComposer as working,
} from "./working-composer-fixture.ts";

test.each([
  ["Tab", false, false, false],
  ["Enter", false, false, false],
  ["Enter", false, true, false],
  ["Enter", true, false, false],
  ["Enter", true, false, true],
] as const)("C-API-81 retained %s rollout after timeout=%s, working repaint=%s, observer failure=%s", async (key, earlierTimeout, workingFirst, failObserver) => {
  const { session, paint, rollout, warnings, writes } = await startWorkingSession("0.179.0", true);
  const text = "Retained handoff";
  const oldTimestamp = new Date(0).toISOString();
  const deliveries: ElwoodDeliveryEvent[] = [];
  const blocked = vi.fn();
  const previousWrites: string[] = [];
  session.on("delivery", (event) => deliveries.push(event));
  if (key === "Enter") {
    await dispatchStop(ptys[0]!, session, "anchor-turn");
    appendRecord(rollout, "task_complete", "anchor-turn");
    await vi.advanceTimersByTimeAsync(250);
    await paint(composer({ working: false }));
  } else await paint(working());
  if (earlierTimeout) {
    const previous = session.sendPrompt("Earlier handoff", { inputTarget: "unchecked" });
    await vi.advanceTimersByTimeAsync(150);
    await previous;
    await paint(composer({ working: false }));
    await vi.advanceTimersByTimeAsync(5_100);
    previousWrites.push(paste("Earlier handoff"), "\r");
  }
  const send = session.sendPrompt(text, {
    inputTarget: "unchecked",
    sendId: "retained",
    onRetainedDraftBlocked: blocked,
  });
  void send.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  if (key === "Tab") await paint(working({ draft: text }));
  await vi.advanceTimersByTimeAsync(149);
  const attempts = [...previousWrites, paste(text), key === "Tab" ? "\t" : "\r"];
  expect(writes()).toEqual(attempts);
  if (earlierTimeout) {
    if (!(session instanceof CodexSessionImpl)) throw new Error("Expected Codex session");
    session.observeRetainedRollout("unknown-root", text, Date.now());
  }
  if (key === "Tab") {
    await paint(working({ pending: text }));
    await dispatchStop(ptys[0]!, session, "anchor-turn");
    appendRecord(rollout, "task_complete", "anchor-turn");
  }
  if (workingFirst) await paint(working());
  const appendUser = (message: string, timestamp: string, owner?: { turn_id: string }) =>
    appendFileSync(
      rollout,
      `${JSON.stringify({
        type: "event_msg",
        timestamp,
        payload: { type: "user_message", message, ...owner },
      })}\n`,
    );
  appendRecord(rollout, "task_started", "transcript-turn");
  appendUser(text, oldTimestamp);
  appendUser(text, new Date().toISOString(), { turn_id: "unrelated-child" });
  appendUser("Unrelated input", new Date().toISOString());
  await vi.advanceTimersByTimeAsync(250);
  await paint(working());
  await vi.advanceTimersByTimeAsync(16_000);
  expect(blocked).toHaveBeenCalledExactlyOnceWith("confirmation-pending");
  expect(deliveries).toEqual([]);

  if (failObserver) {
    if (!(session instanceof CodexSessionImpl)) throw new Error("Expected Codex session");
    const observe = session.observeVerifiedBoundary.bind(session);
    vi.spyOn(session, "observeVerifiedBoundary").mockImplementation((boundary, finalize) => {
      const result = observe(boundary, finalize);
      throw new Error(`Fixture observer throws after ${boundary.phase}: ${String(result)}`);
    });
  }
  appendUser(text, new Date().toISOString());
  await vi.advanceTimersByTimeAsync(250);
  expect(deliveries).toMatchObject([
    { sendId: "retained", outcome: "delivered", turnId: "transcript-turn" },
  ]);
  await send;
  if (failObserver)
    expect(warnings).toContainEqual(
      expect.objectContaining({ code: "codex_transcript_turn_observer_error" }),
    );
  expect(writes()).toEqual(attempts);
  if (key === "Enter") {
    if (!(session instanceof CodexSessionImpl)) throw new Error("Expected Codex session");
    expect(session.resolvePermissionOwner("transcript-turn")).toBeDefined();
    expect(session.ambiguousPermissionOwner("unrelated-future-turn")).toBeUndefined();
  }
});

test("C-API-81 a native completed UserMessage confirms delivery and releases attribution", async () => {
  const { session, cwd, paint, rollout, activities } = await startWorkingSession("0.175.0", true);
  await dispatchStop(ptys[0]!, session, "anchor-turn");
  appendRecord(rollout, "task_complete", "anchor-turn");
  await vi.advanceTimersByTimeAsync(250);
  await paint(composer({ working: false }));
  const text = "Retained handoff";
  const deliveries: ElwoodDeliveryEvent[] = [];
  session.on("delivery", (event) => deliveries.push(event));
  const retained = session.sendPrompt(text, {
    inputTarget: "unchecked",
    sendId: "retained",
    onRetainedDraftBlocked: vi.fn(),
  });
  void retained.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await paint(working());
  appendRecord(rollout, "task_started", "committed-turn");
  // Matches the native 0.175.0 plain-turn item_completed envelope.
  appendFileSync(
    rollout,
    `${JSON.stringify({
      type: "event_msg",
      timestamp: new Date().toISOString(),
      payload: {
        type: "item_completed",
        turn_id: "committed-turn",
        completed_at_ms: Date.now(),
        item: { type: "UserMessage", content: [{ type: "text", text, text_elements: [] }] },
      },
    })}\n`,
  );
  await vi.advanceTimersByTimeAsync(250);
  expect(deliveries).toMatchObject([
    { sendId: "retained", outcome: "delivered", turnId: "committed-turn" },
  ]);
  await retained;

  await dispatchStop(ptys[0]!, session, "committed-turn");
  appendRecord(rollout, "task_complete", "committed-turn");
  await vi.advanceTimersByTimeAsync(250);
  await paint(composer({ working: false }));
  const next = session.sendPrompt("Following ordinary send", {
    sendId: "ordinary",
    inputTarget: "unchecked",
  });
  await vi.advanceTimersByTimeAsync(150);
  await next;
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    cwd,
    session_id: "codex-1",
    hook_event_name: "UserPromptSubmit",
    prompt: "Following ordinary send",
    turn_id: "ordinary-turn",
  });
  expect(activities).toContainEqual(
    expect.objectContaining({ kind: "user_message", sendId: "ordinary" }),
  );
  expect(deliveries).toContainEqual(
    expect.objectContaining({ sendId: "ordinary", outcome: "delivered" }),
  );
});

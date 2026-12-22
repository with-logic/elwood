/** A fresh committed Codex input can recover a missed submit hook (C-API-81). */
import { appendFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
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
  "Tab",
  "Enter",
] as const)("C-API-81 committed user input confirms a retained %s without a hook", async (key) => {
  const { session, paint, rollout, writes } = await startWorkingSession("0.179.0", true);
  const text = "Retained handoff";
  const oldTimestamp = new Date(0).toISOString();
  const deliveries: ElwoodDeliveryEvent[] = [];
  const blocked = vi.fn();
  session.on("delivery", (event) => deliveries.push(event));
  if (key === "Enter") {
    await dispatchStop(ptys[0]!, session, "anchor-turn");
    appendRecord(rollout, "task_complete", "anchor-turn");
    await vi.advanceTimersByTimeAsync(250);
    await paint(composer({ working: false }));
  } else await paint(working());
  const send = session.sendPrompt(text, {
    inputTarget: "unchecked",
    sendId: "retained",
    onRetainedDraftBlocked: blocked,
  });
  void send.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  if (key === "Tab") await paint(working({ draft: text }));
  await vi.advanceTimersByTimeAsync(149);
  expect(writes()).toEqual([paste(text), key === "Tab" ? "\t" : "\r"]);
  if (key === "Tab") {
    await paint(working({ pending: text }));
    await dispatchStop(ptys[0]!, session, "anchor-turn");
    appendRecord(rollout, "task_complete", "anchor-turn");
  }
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

  appendUser(text, new Date().toISOString());
  await vi.advanceTimersByTimeAsync(250);
  await send;
  expect(deliveries).toMatchObject([
    { sendId: "retained", outcome: "delivered", turnId: "transcript-turn" },
  ]);
  expect(writes()).toEqual([paste(text), key === "Tab" ? "\t" : "\r"]);
});

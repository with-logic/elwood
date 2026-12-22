/** A working repaint can precede the first late rollout start for an expired send. */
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
  ["Enter", "rollout", "expired"],
  ["Tab", "rollout", "expired"],
  ["Tab", "hook", "expired"],
  ["Enter", "rollout", "cancelled"],
  ["Tab", "hook", "cancelled"],
] as const)("C-API-81 matching %s successor with %s proof stays queued after %s predecessor", async (key, evidence, predecessor) => {
  const { session, cwd, paint, rollout, writes } = await startWorkingSession("0.179.0", true);
  const text = "Repeated handoff";
  const deliveries: ElwoodDeliveryEvent[] = [];
  const blocked = vi.fn();
  session.on("delivery", (event) => deliveries.push(event));
  await dispatchStop(ptys[0]!, session, "anchor-turn");
  appendRecord(rollout, "task_complete", "anchor-turn");
  await vi.advanceTimersByTimeAsync(250);
  await paint(composer({ working: false }));

  const abort = new AbortController();
  const old = session.sendPrompt(text, {
    inputTarget: "unchecked",
    sendId: predecessor,
    ...(predecessor === "cancelled"
      ? { signal: abort.signal, onRetainedDraftBlocked: vi.fn() }
      : {}),
  });
  const cancelled =
    predecessor === "cancelled"
      ? expect(old).rejects.toMatchObject({ code: "submission_aborted" })
      : undefined;
  void cancelled?.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await paint(composer({ working: false }));
  if (cancelled) {
    abort.abort();
    await cancelled;
  } else {
    await old;
    await vi.advanceTimersByTimeAsync(5_100);
  }
  const previousReceipts =
    predecessor === "expired"
      ? [{ sendId: "expired", outcome: "unconfirmed", reason: "timeout" }]
      : [];
  expect(deliveries).toMatchObject(previousReceipts);
  expect(writes()).toEqual([paste(text), "\r"]);
  const submit = (turnId: string, prompt: string) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      cwd,
      session_id: "codex-1",
      hook_event_name: "UserPromptSubmit",
      turn_id: turnId,
      prompt,
    });
  if (key === "Tab") {
    const intervening = session.sendPrompt("Intervening work", { inputTarget: "unchecked" });
    await vi.advanceTimersByTimeAsync(150);
    await intervening;
    await submit("intervening-turn", "Intervening work");
    await paint(working());
  }
  const oldWrites = [...writes()];

  const retained = session.sendPrompt(text, {
    inputTarget: "unchecked",
    sendId: "retained",
    onRetainedDraftBlocked: blocked,
  });
  const next = session.sendPrompt("Next handoff", { inputTarget: "unchecked" });
  void Promise.all([retained, next]).catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  if (key === "Tab") await paint(working({ draft: text }));
  await vi.advanceTimersByTimeAsync(149);
  const attempts = [...oldWrites, paste(text), key === "Tab" ? "\t" : "\r"];
  expect(writes()).toEqual(attempts);

  // The earlier native Enter only now starts, after the new Enter.
  await paint(working());
  if (evidence === "hook") await submit("late-expired-turn", text);
  else {
    appendRecord(rollout, "task_started", "late-expired-turn");
    appendFileSync(
      rollout,
      `${JSON.stringify({
        type: "event_msg",
        timestamp: new Date().toISOString(),
        payload: { type: "user_message", turn_id: "late-expired-turn", message: text },
      })}\n`,
    );
  }
  await vi.advanceTimersByTimeAsync(250);

  expect.soft(deliveries).toMatchObject(previousReceipts);
  expect.soft(writes()).toEqual(attempts);
  await vi.advanceTimersByTimeAsync(16_000);
  expect(blocked).toHaveBeenCalledExactlyOnceWith("confirmation-pending");
});

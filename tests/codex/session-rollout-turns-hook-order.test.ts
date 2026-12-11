/** Native hooks may lead the rollout by a turn while an approval is on screen (§7A.3). */
import { expect, test, vi } from "vitest";
import { CodexRolloutOrder } from "../../src/codex/session/rollout-order.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { codexComposer, codexTty } from "../fixtures/trust-composer.ts";
import { ptys } from "./helpers.ts";
import { recordedSuccessor } from "./rollout-successor.ts";
import { boundaries, launch } from "./rollout-turns-harness.ts";

test("C-CODEX-30 clearing a predecessor approval holds input until the accepted successor completes", async () => {
  const { session, attach, append, poll, paint } = await launch();
  const previous = boundaries("plain-turn");
  const successor = recordedSuccessor();
  await attach();
  append(previous.start);
  await poll();
  await paint(codexCommandApprovalRender);
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    cwd: session.cwd,
    turn_id: successor.start.payload.turn_id,
    prompt: "successor",
  });
  await paint(codexTty(codexComposer));
  expect(session.status).toBe("blocked");
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({
      evidence: "blocking_prompt_cleared",
      reason: "ignored: awaiting the accepted Codex turn",
    }),
  );
  append(previous.end);
  await poll();
  expect(session.status).toBe("blocked");
  append(successor.start, successor.end);
  await poll();
  expect(session.status).toBe("ready");
});

test.each([
  false,
  true,
])("C-CODEX-30 a Stop leaves an approval blocked until its idle clearance (verified start %s)", async (verified) => {
  const { session, attach, append, poll, paint, stopHook } = await launch();
  const { start } = boundaries("plain-turn");
  await attach();
  if (verified) {
    append(start);
    await poll();
  }
  await paint(codexCommandApprovalRender);
  await stopHook(start.payload.turn_id);
  await vi.advanceTimersByTimeAsync(800);
  expect(session.status).toBe("blocked");
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(800);
  expect(session.status).toBe("ready");
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "blocking_prompt_cleared", from: "blocked", to: "ready" }),
  );
});

test("C-CODEX-30 earlier rollout records suppress rendered edges until the successor draws fresh work", () => {
  const order = new CodexRolloutOrder();
  order.observeSubmit("successor");
  const earlier = { turnId: "earlier", type: "task_started" } as const;
  expect(
    order.scanSupersedesFrame("rendered_turn_started", () => order.observeBoundary(earlier)),
  ).toBe(true);
  expect(order.observeBoundary({ turnId: "unrelated", type: "task_complete" })).toBe(false);
  expect(
    order.scanSupersedesFrame("rendered_turn_ended", () =>
      order.observeBoundary({ ...earlier, type: "task_complete" }),
    ),
  ).toBe(true);
  expect(order.scanSupersedesFrame("rendered_turn_started", () => {})).toBe(false);
  expect(order.acceptsStopTurn("successor")).toBe(true);
});

test("C-CODEX-30 the bounded retirement history keeps the most recent 64 turn IDs", () => {
  const order = new CodexRolloutOrder();
  for (let index = 0; index < 65; index += 1) {
    order.observeSubmit(String(index));
    order.retire();
  }
  expect(order.hasRetired("0")).toBe(false);
  expect(order.hasRetired("1")).toBe(true);
  expect(order.hasRetired("64")).toBe(true);
});

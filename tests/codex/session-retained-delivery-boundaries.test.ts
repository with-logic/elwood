/** Retained delivery does not infer ownership from an older turn or cancelled draft (C-API-81). */
import { expect, test, vi } from "vitest";
import { withStopInput } from "../../src/core/stop-input.ts";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { paste } from "./backstop-harness.ts";
import { dispatchStop, ptys } from "./helpers.ts";
import {
  composer as idle,
  startWorkingSession,
  capturedComposer as working,
} from "./working-composer-fixture.ts";

test("C-API-81 cancelling before the first write never owns or blocks a later send", async () => {
  const { session, paint, writes } = await startWorkingSession("0.179.0");
  await dispatchStop(ptys[0]!, session, "anchor-turn");
  await paint(idle({ working: false }));
  const controller = new AbortController();
  const cancelled = session.sendPrompt("Cancel before paste", {
    signal: controller.signal,
    onRetainedDraftBlocked: vi.fn(),
  });
  const aborted = expect(cancelled).rejects.toMatchObject({
    code: "submission_aborted",
    details: { dispatchStage: "none" },
  });
  controller.abort();
  await aborted;
  const next = session.sendPrompt("Next handoff", { inputTarget: "unchecked" });
  await vi.advanceTimersByTimeAsync(150);
  await next;
  expect(writes()).toEqual([paste("Next handoff"), "\r"]);
});

test("C-API-81 an earlier matching turn cannot claim the retained Tab", async () => {
  const { session, cwd, paint, writes } = await startWorkingSession("0.179.0");
  const text = "Retained handoff";
  const deliveries: ElwoodDeliveryEvent[] = [];
  session.on("delivery", (event) => deliveries.push(event));
  await paint(working());
  const first = session.sendPrompt(text, {
    inputTarget: "unchecked",
    sendId: "retained",
    onRetainedDraftBlocked: vi.fn(),
  });
  const next = session.sendPrompt("Next handoff", { inputTarget: "unchecked" });
  void Promise.all([first, next]).catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  await paint(working({ draft: text }));
  await vi.advanceTimersByTimeAsync(149);
  await paint(working({ pending: text }));
  const submit = (turnId: string) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      cwd,
      session_id: "codex-1",
      hook_event_name: "UserPromptSubmit",
      prompt: text,
      turn_id: turnId,
    });
  await submit("anchor-turn");
  await vi.advanceTimersByTimeAsync(1);
  expect(deliveries).toEqual([]);
  expect(writes()).toEqual([paste(text), "\t"]);
  await withStopInput({ hookName: "Stop", session }, () =>
    expect(session.sendMessage("Wait behind the retained head")).rejects.toMatchObject({
      code: "invalid_input_target",
    }),
  );
  await submit("accepted-turn");
  await first;
  await vi.advanceTimersByTimeAsync(1);
  expect(deliveries).toMatchObject([
    { sendId: "retained", outcome: "delivered", turnId: "accepted-turn" },
  ]);
  expect(writes()).toEqual([paste(text), "\t", paste("Next handoff")]);
});

test("C-API-81 cancelling an occupied retained Enter releases its successor only after empty paint", async () => {
  const { session, paint, writes } = await startWorkingSession("0.179.0");
  await dispatchStop(ptys[0]!, session, "anchor-turn");
  await paint(idle({ working: false }));
  const controller = new AbortController();
  const first = session.sendPrompt("Draft", {
    inputTarget: "unchecked",
    signal: controller.signal,
    onRetainedDraftBlocked: vi.fn(),
  });
  const aborted = expect(first).rejects.toMatchObject({ code: "submission_aborted" });
  void aborted.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await paint(idle({ working: false, draft: "Draft" }));
  const next = session.sendPrompt("Next handoff", { inputTarget: "unchecked" });
  void next.catch(() => undefined);
  controller.abort();
  await aborted;
  await vi.advanceTimersByTimeAsync(750);
  expect(writes()).toEqual([paste("Draft"), "\r"]);
  await paint(idle({ working: false }));
  await vi.advanceTimersByTimeAsync(1);
  expect(writes()).toEqual([paste("Draft"), "\r", paste("Next handoff")]);
  await paint(idle({ working: false, draft: "Next handoff" }));
  await vi.advanceTimersByTimeAsync(150);
  await next;
  expect(writes().at(-1)).toBe("\r");
});

test.each([
  false,
  true,
])("C-API-81 a distinct native Enter echo confirms a reused turn after manual Enter=%s", async (manual) => {
  const { session, cwd, paint, writes } = await startWorkingSession("0.179.0");
  const text = "A distinct follow-up";
  const deliveries: ElwoodDeliveryEvent[] = [];
  session.on("delivery", (event) => deliveries.push(event));
  await paint(working());
  const send = session.sendPrompt(text, {
    inputTarget: "unchecked",
    sendId: "retained",
    onRetainedDraftBlocked: vi.fn(),
  });
  void send.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  await paint(working({ draft: text, queueHint: false }));
  await vi.advanceTimersByTimeAsync(149);
  expect(writes()).toEqual([paste(text), "\r"]);
  if (manual) await session.sendKeys("\r");
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    cwd,
    session_id: "codex-1",
    hook_event_name: "UserPromptSubmit",
    prompt: text,
    turn_id: "anchor-turn",
  });
  await paint(working());
  await vi.advanceTimersByTimeAsync(1);
  expect(deliveries).toMatchObject([
    { sendId: "retained", outcome: "delivered", turnId: "anchor-turn" },
  ]);
  await send;
});

test("C-API-81 caller clearance retires the cancelled Tab before a same-text Enter", async () => {
  const { session, cwd, paint, writes } = await startWorkingSession("0.179.0");
  const text = "Same handoff";
  const signal = new AbortController();
  await paint(working());
  const first = session.sendPrompt(text, {
    inputTarget: "unchecked",
    signal: signal.signal,
    onRetainedDraftBlocked: vi.fn(),
  });
  const cancelled = expect(first).rejects.toMatchObject({ code: "submission_aborted" });
  void cancelled.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  await paint(working({ draft: text }));
  await vi.advanceTimersByTimeAsync(149);
  await session.sendKeys("\u0015");
  await paint(working());
  await vi.advanceTimersByTimeAsync(1);
  signal.abort();
  await cancelled;
  await dispatchStop(ptys[0]!, session, "anchor-turn");
  await paint(idle({ working: false }));
  const next = session.sendPrompt(text, {
    inputTarget: "unchecked",
    onRetainedDraftBlocked: vi.fn(),
  });
  void next.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste(text), "\t", "\u0015", paste(text), "\r"]);
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    cwd,
    session_id: "codex-1",
    hook_event_name: "UserPromptSubmit",
    prompt: text,
    turn_id: "next-turn",
  });
  await paint(working());
  await next;
});

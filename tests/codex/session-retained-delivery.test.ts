/** Reproduce a swallowed recovery Enter and the resulting occupied composer (C-API-81). */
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

test.each([
  "unchecked",
  "verified",
  "force",
] as const)("C-API-81 %s retries Enter when its owned Tab draft survives recovery", async (inputTarget) => {
  const { session, cwd, paint, writes } = await startWorkingSession("0.179.0");
  const text = "Retained handoff";
  await paint(working());
  const blocked = vi.fn();
  const first = session.sendPrompt(text, {
    inputTarget,
    onRetainedDraftBlocked: blocked,
  });
  const next = session.sendPrompt("Next handoff", { inputTarget: "unchecked" });
  void Promise.all([first, next]).catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  await paint(working({ draft: text }));
  await vi.advanceTimersByTimeAsync(149);
  expect(writes()).toEqual([paste(text), "\t"]);

  await dispatchStop(ptys[0]!, session, "anchor-turn");
  await paint(idle({ working: false, draft: text }));
  await vi.advanceTimersByTimeAsync(5_100);
  expect(writes()).toEqual([paste(text), "\t", "\r"]);

  await vi.advanceTimersByTimeAsync(4_050);
  expect(writes()).toEqual([paste(text), "\t", "\r"]);
  // Codex ignored recovery Enter and repainted the exact owned draft.
  await paint(idle({ working: false, draft: text }));
  await vi.advanceTimersByTimeAsync(50);
  expect(writes()).toEqual([paste(text), "\t", "\r", "\r"]);
  await paint(idle({ working: false }));
  await vi.advanceTimersByTimeAsync(250);
  expect(writes()).toEqual([paste(text), "\t", "\r", "\r"]);
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    cwd,
    session_id: "codex-1",
    hook_event_name: "UserPromptSubmit",
    prompt: text,
    turn_id: "recovered-turn",
  });
  await first;
  await vi.advanceTimersByTimeAsync(1);
  expect(writes()).toEqual([paste(text), "\t", "\r", "\r", paste("Next handoff")]);
  expect(blocked).not.toHaveBeenCalled();
});

test.each([
  "verified",
  "unchecked",
] as const)("C-API-81 %s retry exhaustion leaves both sends pending until manual submit", async (inputTarget) => {
  const { session, cwd, paint, writes } = await startWorkingSession("0.179.0");
  const text = "Retained handoff";
  const occupied = idle({ working: false, draft: text });
  await dispatchStop(ptys[0]!, session, "anchor-turn");
  await paint(idle({ working: false }));
  const deliveries: ElwoodDeliveryEvent[] = [];
  session.on("delivery", (event) => {
    deliveries.push(event);
  });
  const onBlocked = vi.fn();
  const first = session.sendPrompt(text, {
    inputTarget,
    sendId: "retained",
    onRetainedDraftBlocked: onBlocked,
  });
  const next = session.sendPrompt("Next handoff", { inputTarget: "unchecked" });
  const settled = vi.fn();
  void first.then(settled, settled);
  void next.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste(text), "\r"]);
  for (const [index, interval] of [3_000, 4_000, 5_000].entries()) {
    await paint(occupied);
    await vi.advanceTimersByTimeAsync(interval - 1);
    expect(writes()).toHaveLength(index + 2);
    await vi.advanceTimersByTimeAsync(1);
    expect(writes()).toHaveLength(index + 3);
  }
  const attempts = [paste(text), "\r", "\r", "\r", "\r"];
  expect(writes()).toEqual(attempts);
  await paint(occupied);
  await vi.advanceTimersByTimeAsync(25_000);
  expect(writes()).toEqual(attempts);
  expect(onBlocked).toHaveBeenCalledExactlyOnceWith("draft-retained");
  expect(settled).not.toHaveBeenCalled();
  expect(deliveries).toEqual([]);

  await session.sendKeys("\r");
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    cwd,
    session_id: "codex-1",
    hook_event_name: "UserPromptSubmit",
    prompt: text,
    turn_id: "manual-turn",
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(writes()).toEqual([...attempts, "\r"]);
  expect(settled).not.toHaveBeenCalled();
  expect(deliveries).toEqual([]);
  await paint(working());
  await first;
  await vi.advanceTimersByTimeAsync(1);
  expect(deliveries).toMatchObject([
    { sendId: "retained", outcome: "delivered", turnId: "manual-turn" },
  ]);
  expect(writes()).toEqual([...attempts, "\r", paste("Next handoff")]);
});

test("C-API-81 retained prompt delivery cannot wait inside its Stop callback", async () => {
  const { session, writes } = await startWorkingSession("0.179.0");
  await withStopInput({ hookName: "Stop", session }, () =>
    expect(
      session.sendPrompt("Wait for myself", { onRetainedDraftBlocked: vi.fn() }),
    ).rejects.toMatchObject({
      code: "invalid_input_target",
    }),
  );
  expect(writes()).toEqual([]);
});

test("C-API-81 a rejected first Enter retains the draft for native recovery", async () => {
  const { session, cwd, paint, writes } = await startWorkingSession("0.179.0");
  const draft = "Retained after a rejected write";
  await dispatchStop(ptys[0]!, session, "anchor-turn");
  await paint(idle({ working: false }));
  const blocked = vi.fn();
  const first = session.sendPrompt(draft, {
    inputTarget: "unchecked",
    onRetainedDraftBlocked: blocked,
  });
  void first.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  expect(writes()).toEqual([paste(draft)]);
  vi.spyOn(ptys[0]!, "write").mockImplementationOnce(() => {
    throw new Error("fixture rejected first Enter");
  });
  await vi.advanceTimersByTimeAsync(149);
  expect(writes()).toEqual([paste(draft)]);
  await paint(idle({ working: false, draft }));
  await vi.advanceTimersByTimeAsync(3_100);
  expect(writes()).toEqual([paste(draft), "\r"]);
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    cwd,
    session_id: "codex-1",
    hook_event_name: "UserPromptSubmit",
    prompt: draft,
    turn_id: "recovered-turn",
  });
  await paint(idle({ working: false }));
  await first;
  expect(blocked).not.toHaveBeenCalled();
});

test.each([
  "caller",
  "foreign",
] as const)("C-API-81 a retained prompt never retries a %s draft", async (owner) => {
  const { session, paint, warnings, writes } = await startWorkingSession("0.179.0");
  await dispatchStop(ptys[0]!, session, "anchor-turn");
  await paint(idle({ working: false }));
  const signal = new AbortController();
  const blocked = vi.fn().mockRejectedValue(new Error("fixture observer rejected"));
  const send = session.sendPrompt("Draft", {
    inputTarget: "unchecked",
    onRetainedDraftBlocked: blocked,
    signal: signal.signal,
  });
  const result = expect(send).rejects.toMatchObject({ code: "submission_aborted" });
  void result.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  if (owner === "caller") await session.sendKeys("\x1b[D");
  await paint(idle({ working: false, draft: owner === "caller" ? "Draft" : "Unrelated draft" }));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(writes()).toEqual([paste("Draft"), "\r", ...(owner === "caller" ? ["\x1b[D"] : [])]);
  expect(blocked).toHaveBeenCalledOnce();
  expect(warnings).toContainEqual(expect.objectContaining({ code: "delivery_observer_failed" }));
  signal.abort();
  await result;
});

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
  for (const interval of [3_050, 4_050, 5_050]) {
    await paint(occupied);
    await vi.advanceTimersByTimeAsync(interval);
  }
  const attempts = [paste(text), "\r", "\r", "\r", "\r"];
  expect(writes()).toEqual(attempts);
  await paint(occupied);
  await vi.advanceTimersByTimeAsync(25_000);
  expect(writes()).toEqual(attempts);
  expect(onBlocked).toHaveBeenCalledOnce();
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

test("C-API-81 a retained prompt never retries a caller-owned draft", async () => {
  const { session, paint, writes } = await startWorkingSession("0.179.0");
  await dispatchStop(ptys[0]!, session, "anchor-turn");
  await paint(idle({ working: false }));
  const signal = new AbortController();
  const blocked = vi.fn();
  const send = session.sendPrompt("Draft", {
    inputTarget: "unchecked",
    onRetainedDraftBlocked: blocked,
    signal: signal.signal,
  });
  const result = expect(send).rejects.toMatchObject({ code: "submission_aborted" });
  void result.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await session.sendKeys("\x1b[D");
  await paint(idle({ working: false, draft: "Draft" }));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(writes()).toEqual([paste("Draft"), "\r", "\x1b[D"]);
  expect(blocked).toHaveBeenCalledOnce();
  signal.abort();
  await result;
});

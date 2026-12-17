/** Codex explicit prompt bursts wait for the preceding send's native acceptance (C-API-73). */
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { resetFakes } from "./helpers.ts";
import { startCodexPromptSession } from "./session-prompt-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test.each([
  4, 6, 8,
])("C-API-73 %i back-to-back prompts receive matching native receipts in FIFO order", async (size) => {
  const { session, pty, trySubmit } = await startCodexPromptSession();
  const receipts: ElwoodDeliveryEvent[] = [];
  const order: string[] = [];
  session.on("activity", (e) => {
    if (e.kind === "user_message") order.push(String(e.turnId));
  });
  session.on("delivery", (e) => {
    receipts.push(e);
    order.push(e.sendId);
  });
  vi.useFakeTimers();
  const texts = Array.from({ length: size }, (_, i) => `Scheduled test prompt ${i + 1}`);
  const sends = texts.map((text, i) =>
    session.sendPrompt(text, { inputTarget: "unchecked", sendId: `send-${i}` }),
  );
  const writes: string[] = [];
  for (const [i, text] of texts.entries()) {
    await vi.advanceTimersByTimeAsync(500);
    writes.push(`\x1b[200~${text}\x1b[201~`, "\r");
    expect(pty.writes).toEqual(writes);
    await sends[i];
    await trySubmit(text, `turn-${i}`);
    expect(order.slice(i * 2)).toEqual([`turn-${i}`, `send-${i}`]);
    expect(receipts.at(-1)).toMatchObject({
      sendId: `send-${i}`,
      outcome: "delivered",
      turnId: `turn-${i}`,
    });
  }
  expect(receipts).toHaveLength(size);
});

test("C-API-70 C-API-73 Codex 0.178.0 confirms four prompt receipts across two native turn IDs", async () => {
  const { session, pty, trySubmit } = await startCodexPromptSession();
  const receipts: ElwoodDeliveryEvent[] = [];
  const warnings: string[] = [];
  const events: unknown[] = [];
  session.on("activity", (activity) => {
    if (activity.kind === "user_message") events.push(activity);
  });
  session.on("delivery", (event) => {
    receipts.push(event);
    events.push(event);
  });
  session.on("warning", (event) => warnings.push(event.code));
  vi.useFakeTimers();
  const texts = ["one", "two", "three", "four"];
  const sends = texts.map((text) =>
    session.sendPrompt(text, { inputTarget: "unchecked", sendId: text }),
  );
  void Promise.all(sends).catch(() => undefined); // Allow teardown after a failed write assertion.
  const turns = ["first-root", "first-root", "second-root", "second-root"];
  for (const [i, text] of texts.entries()) {
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toHaveLength(2 * (i + 1));
    await sends[i];
    await trySubmit(text, turns[i]);
    expect(events.slice(i * 2)).toMatchObject([
      {
        kind: "user_message",
        text,
        sendId: text,
        nativePrompt: text,
        promptProvenance: { origin: "api", input: "pasted" },
        turnId: turns[i],
      },
      { sendId: text, outcome: "delivered", turnId: turns[i] },
    ]);
  }
  await vi.advanceTimersByTimeAsync(5_000);
  expect(warnings).not.toContain("prompt_start_unconfirmed");
  expect(pty.writes).toEqual(texts.flatMap((t) => [`\x1b[200~${t}\x1b[201~`, "\r"]));
  expect(receipts).toHaveLength(4);
});

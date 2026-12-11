/** Verify native Claude Stop dispatch and delivery receipt ownership (PRD §5.4, C-API-73). */
import { afterEach, expect, test } from "vitest";
import { resetFakes } from "./helpers.ts";
import { setupClaudeReceipt } from "./session-delivery-fixture.ts";

afterEach(resetFakes);

test("C-API-73 guidance written during Stop cannot claim the ending turn", async () => {
  const { session, hook, paint, pty, submit, receipts, messages } = await setupClaudeReceipt();
  await session.sendMessage("first");
  await submit("first", "ending");
  await paint();

  session.on("hook:Stop", async () => {
    expect(session.status).toBe("running");
    await session.sendGuidance("follow-up", { sendId: "follow-up" });
    expect(pty.writes.slice(-2)).toEqual(["\x1b[200~follow-up\x1b[201~", "\r"]);
    await submit("follow-up", "ending");
    return undefined;
  });
  await hook({ hook_event_name: "Stop", prompt_id: "ending" });

  await expect
    .poll(() => receipts)
    .toMatchObject([{ sendId: "follow-up", outcome: "unconfirmed", reason: "unattributed" }]);
  expect(messages().at(-1)).toMatchObject({ text: "follow-up", turnId: "ending" });
  expect(messages().at(-1)).not.toHaveProperty("sendId");
});

test("C-API-73 guidance after an unheld Stop cannot deliver under the ended turn", async () => {
  const { session, hook, paint, submit, receipts } = await setupClaudeReceipt();
  await session.sendMessage(" first ");
  await submit(" first", "ended");
  await hook({ hook_event_name: "Stop", prompt_id: "ended" });
  await paint();
  expect(session.status).toBe("ready");
  await session.sendGuidance(" next ", { sendId: "caller" });
  await submit(" next", "ended");
  await expect
    .poll(() => receipts)
    .toMatchObject([{ sendId: "caller", outcome: "unconfirmed", reason: "unattributed" }]);
  await submit(" next", "re-screened-after-end");
  expect(receipts).toHaveLength(1);
  await hook({ hook_event_name: "Stop" });
  expect(session.status).toBe("running");
  await hook({ hook_event_name: "Stop", prompt_id: "re-screened-after-end" });
  await paint();
  await session.sendMessage(" distinct ", { sendId: "next" });
  await submit(" distinct", "new-turn");
  await expect
    .poll(() => receipts.at(-1))
    .toMatchObject({ sendId: "next", outcome: "delivered", turnId: "new-turn" });
});

test("C-API-73 a pending Stop also guards caller input while a blocked Stop allows later guidance", async () => {
  const { session, hook, paint, submit, receipts } = await setupClaudeReceipt();
  await session.sendMessage("first");
  await submit("first", "ending");
  await paint();
  const handlerStarted = Promise.withResolvers<void>();
  const blockStop = Promise.withResolvers<void>();
  session.on("hook:Stop", async () => {
    handlerStarted.resolve();
    await blockStop.promise;
    return { decision: "block", reason: "Continue the current turn." };
  });
  const stop = hook({ hook_event_name: "Stop", prompt_id: "ending" });
  try {
    await handlerStarted.promise;
    await session.sendGuidance("before decision", { sendId: "during" });
    await submit("before decision", "ending");
  } finally {
    blockStop.resolve();
    await stop;
  }

  expect(session.status).toBe("running");
  await session.sendGuidance("after decision", { sendId: "after" });
  await submit("after decision", "ending");
  await expect
    .poll(() => receipts)
    .toMatchObject([
      { sendId: "during", outcome: "unconfirmed", reason: "unattributed" },
      { sendId: "after", outcome: "delivered", turnId: "ending" },
    ]);
});

test("C-API-73 an observed new turn can own guidance while the previous Stop is still pending", async () => {
  const { session, hook, paint, submit, receipts } = await setupClaudeReceipt();
  await session.sendMessage("first");
  await submit("first", "ending");
  await paint();

  session.on("hook:Stop", async () => {
    await session.sendGuidance("new turn", { sendId: "new" });
    await submit("new turn", "fresh");
    await session.sendGuidance("verified guidance", { sendId: "guidance" });
    await submit("verified guidance", "fresh");
    return undefined;
  });
  await hook({ hook_event_name: "Stop", prompt_id: "ending" });

  await expect
    .poll(() => receipts)
    .toMatchObject([
      { sendId: "new", outcome: "delivered", turnId: "fresh" },
      { sendId: "guidance", outcome: "delivered", turnId: "fresh" },
    ]);
});

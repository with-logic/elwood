/**
 * Claude low-level sends with a caller ID publish one `delivery` receipt, through authenticated
 * bridge hooks and FakePty writes (PRD §5.4, C-API-73).
 */
import { afterEach, expect, onTestFinished, test } from "vitest";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(resetFakes);

/** A turn of the event loop: a receipt publishes in a microtask after it settles. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function setup() {
  const activity = await startPromptActivitySession();
  onTestFinished(() => activity.session.teardown());
  const order: string[] = [];
  const receipts: ElwoodDeliveryEvent[] = [];
  activity.session.on("activity", (event) => {
    if (event.kind === "user_message") order.push(`user_message ${event.turnId}`);
  });
  activity.session.on("delivery", (event) => {
    order.push(`delivery ${event.sendId}`);
    receipts.push(event);
  });
  return { ...activity, order, receipts };
}

test.each([
  "sendMessage",
  "sendPrompt",
  "sendGuidance",
] as const)("C-API-73 %s is delivered under its hook's turn ID, after its user_message", async (method) => {
  const { session, submit, receipts, order } = await setup();
  await session[method](" hello ", { sendId: "caller-1" });
  await tick();
  expect(receipts).toEqual([]);
  await submit(" hello", "native-1");
  await expect.poll(() => receipts).toHaveLength(1);
  expect(receipts).toEqual([
    {
      elwoodSessionId: session.elwoodSessionId,
      agent: "claude",
      sendId: "caller-1",
      outcome: "delivered",
      turnId: "native-1",
    },
  ]);
  expect(Object.isFrozen(receipts[0])).toBe(true);
  expect(order).toEqual(["user_message native-1", "delivery caller-1"]);
});

test("C-API-73 a send without a caller ID publishes no receipt", async () => {
  const { session, submit, receipts, messages } = await setup();
  await session.sendMessage(" hello ");
  await submit(" hello", "native-1");
  await tick();
  expect(messages()).toHaveLength(1);
  expect(receipts).toEqual([]);
});

test("C-API-73 caller input ends tracking: the entered send is unattributed, a later one untracked", async () => {
  const { session, hook, paint, receipts } = await setup();
  await session.sendMessage(" first ", { sendId: "first" });
  await session.sendKeys("x");
  // A queued send waits for the dispatched turn to end.
  await hook({ hook_event_name: "Stop" });
  await paint();
  await session.sendMessage(" later ", { sendId: "later" });
  await expect.poll(() => receipts).toHaveLength(2);
  expect(receipts).toMatchObject([
    { sendId: "first", outcome: "unconfirmed", reason: "unattributed" },
    { sendId: "later", outcome: "unconfirmed", reason: "untracked" },
  ]);
});

test("C-API-73 a native submission of a different prompt leaves the send unattributed", async () => {
  const { session, submit, receipts } = await setup();
  await session.sendPrompt(" prompt ", { sendId: "caller" });
  await submit("different", "native-id");
  await expect
    .poll(() => receipts)
    .toMatchObject([{ sendId: "caller", outcome: "unconfirmed", reason: "unattributed" }]);
});

test("C-API-73 guidance Claude takes into a running turn is delivered under that turn's ID", async () => {
  const { session, paint, submit, receipts, messages } = await setup();
  await session.sendMessage(" first ", { sendId: "one" });
  await submit(" first", "running");
  await paint();
  await session.sendGuidance(" next ", { sendId: "two" });
  expect(receipts.map((receipt) => receipt.sendId)).toEqual(["one"]);
  await submit(" next", "running");
  await expect.poll(() => receipts).toHaveLength(2);
  expect(receipts[1]).toMatchObject({ sendId: "two", outcome: "delivered", turnId: "running" });
  expect(messages().at(-1)).toHaveProperty("sendId", "two");
});

test("C-API-73 an ordinary Claude send under an existing ID remains unconfirmed", async () => {
  const { session, hook, paint, submit, receipts } = await setup();
  await session.sendMessage(" first ");
  await submit(" first", "running");
  await hook({ hook_event_name: "Stop" });
  await paint();
  await session.sendMessage(" next ", { sendId: "caller" });
  await submit(" next", "running");
  await expect
    .poll(() => receipts)
    .toMatchObject([{ sendId: "caller", outcome: "unconfirmed", reason: "unattributed" }]);
});

test("C-API-73 guidance after an unheld Stop cannot deliver under the ended turn", async () => {
  const { session, hook, paint, submit, receipts } = await setup();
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
  await paint();
  await session.sendMessage(" distinct ", { sendId: "next" });
  await submit(" distinct", "new-turn");
  await expect
    .poll(() => receipts.at(-1))
    .toMatchObject({ sendId: "next", outcome: "delivered", turnId: "new-turn" });
});

test("C-API-73 a closing session leaves an entered send unattributed", async () => {
  const { session, receipts } = await setup();
  await session.sendMessage(" pending ", { sendId: "pending" });
  await session.stop();
  await expect
    .poll(() => receipts)
    .toMatchObject([{ sendId: "pending", outcome: "unconfirmed", reason: "unattributed" }]);
});

test("C-API-73 delivery listeners that throw or reject change nothing", async () => {
  const { session, hook, paint, submit, receipts } = await setup();
  session.on("delivery", () => {
    throw new Error("listener failed");
  });
  session.on("delivery", () => Promise.reject(new Error("late listener failure")));
  const after: string[] = [];
  session.on("delivery", (event) => after.push(event.sendId));
  await session.sendMessage(" one ", { sendId: "one" });
  await submit(" one", "native-1");
  await expect.poll(() => after).toEqual(["one"]);
  await hook({ hook_event_name: "Stop" });
  await paint();
  await session.sendMessage(" two ", { sendId: "two" });
  await submit(" two", "native-2");
  await expect.poll(() => receipts.map((receipt) => receipt.sendId)).toEqual(["one", "two"]);
});

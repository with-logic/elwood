/**
 * Claude low-level sends with a caller ID publish one `delivery` receipt, through authenticated
 * bridge hooks and FakePty writes (PRD §5.4, C-API-73).
 */
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodWarningEvent } from "../../src/index.ts";
import { resetFakes } from "./helpers.ts";
import { setupClaudeReceipt } from "./session-delivery-fixture.ts";

afterEach(resetFakes);

/** A turn of the event loop: a receipt publishes in a microtask after it settles. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test.each([
  "sendMessage",
  "sendPrompt",
  "sendGuidance",
] as const)("C-API-73 %s is delivered under its hook's turn ID, after its user_message", async (method) => {
  const { session, submit, receipts, order } = await setupClaudeReceipt();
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
  const { session, submit, receipts, messages } = await setupClaudeReceipt();
  await session.sendMessage(" hello ");
  await submit(" hello", "native-1");
  await tick();
  expect(messages()).toHaveLength(1);
  expect(receipts).toEqual([]);
});

test("C-API-73 caller input ends tracking: the entered send is unattributed, a later one untracked", async () => {
  const { session, hook, paint, receipts } = await setupClaudeReceipt();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const first = session.sendMessage(" first ", { sendId: "first" });
    await vi.advanceTimersByTimeAsync(200);
    await first;
    await session.sendKeys("x");
    await hook({ hook_event_name: "Stop" });
    await paint();
    // Losing attribution does not skip the raw message's confirmation deadline.
    const next = session.sendMessage(" later ", { sendId: "later" });
    await vi.advanceTimersByTimeAsync(15_200);
    await next;
  } finally {
    vi.useRealTimers();
  }
  await expect.poll(() => receipts).toHaveLength(2);
  expect(receipts).toMatchObject([
    { sendId: "first", outcome: "unconfirmed", reason: "unattributed" },
    { sendId: "later", outcome: "unconfirmed", reason: "untracked" },
  ]);
});

test("C-API-73 a native submission of a different prompt leaves the send unattributed", async () => {
  const { session, submit, receipts } = await setupClaudeReceipt();
  await session.sendPrompt(" prompt ", { sendId: "caller" });
  await submit("different", "native-id");
  await expect
    .poll(() => receipts)
    .toMatchObject([{ sendId: "caller", outcome: "unconfirmed", reason: "unattributed" }]);
});

test("C-API-73 guidance Claude takes into a running turn is delivered under that turn's ID", async () => {
  const { session, paint, submit, receipts, messages } = await setupClaudeReceipt();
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
  const { session, hook, paint, submit, receipts } = await setupClaudeReceipt();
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

test("C-API-73 a late authenticated submit keeps the caller ID after its receipt times out", async () => {
  const { session, submit, receipts, messages } = await setupClaudeReceipt();
  const timeout = { sendId: "late", outcome: "unconfirmed", reason: "timeout" };
  vi.useFakeTimers();
  try {
    const sent = session.sendMessage("late native confirmation", { sendId: "late" });
    await vi.advanceTimersByTimeAsync(1_000);
    await sent;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(receipts).toMatchObject([timeout]);
    expect(messages()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
  await submit("late native confirmation", "late-native");
  await tick();
  expect(receipts).toMatchObject([timeout]);
  expect(messages()).toMatchObject([{ sendId: "late", turnId: "late-native" }]);
});

test("C-API-73 a closing session leaves an entered send unattributed", async () => {
  const { session, receipts } = await setupClaudeReceipt();
  await session.sendMessage(" pending ", { sendId: "pending" });
  await session.stop();
  await expect
    .poll(() => receipts)
    .toMatchObject([{ sendId: "pending", outcome: "unconfirmed", reason: "unattributed" }]);
});

test.each([
  {
    failure: "throws",
    fail(error: Error) {
      throw error;
    },
  },
  { failure: "rejects", fail: (error: Error) => Promise.reject(error) },
])("C-API-73 a delivery listener that $failure warns once without interrupting receipts", async ({
  fail,
}) => {
  const { session, hook, paint, submit, receipts } = await setupClaudeReceipt();
  const warnings: ElwoodWarningEvent[] = [];
  const activities: unknown[] = [];
  session.on("warning", (event) => warnings.push(event));
  session.on("activity", (event) => {
    if (event.kind === "warning") activities.push(event.raw);
  });
  session.on("delivery", () => fail(new Error("private callback context")));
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
  await expect
    .poll(() => warnings)
    .toEqual([
      {
        elwoodSessionId: session.elwoodSessionId,
        agent: "claude",
        source: "lifecycle",
        code: "delivery_observer_failed",
        severity: "warning",
        message: "A delivery receipt listener failed.",
        raw: "delivery_observer_failed",
      },
    ]);
  expect(activities).toEqual(warnings);
});

/**
 * Codex low-level sends with a caller ID publish one `delivery` receipt, through the native
 * submit hook and FakePty writes (PRD §5.4, C-API-73).
 */
import { afterEach, expect, onTestFinished, test } from "vitest";
import { type ElwoodDeliveryEvent, resumeCodex, startCodex } from "../../src/index.ts";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { becomeReady, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(resetFakes);

async function setup({ resumed = false } = {}) {
  installFakes();
  const cwd = tempDir();
  const initial = await startCodex({ cwd });
  onTestFinished(() => initial.teardown());
  await becomeReady(initial.elwoodSessionId, cwd, { session_id: "codex-id" });
  if (resumed) await initial.stop();
  const session = resumed
    ? await resumeCodex({ cwd, elwoodSessionId: initial.elwoodSessionId })
    : initial;
  if (resumed) onTestFinished(() => session.teardown());
  const pty = ptys.at(-1)!;
  pty.emitData(`\x1b[2J\x1b[H${codexTty(codexSmallComposer)}`);
  await session.terminal.settled();
  await session.waitForStatus((status) => status === "ready");
  const order: string[] = [];
  const receipts: ElwoodDeliveryEvent[] = [];
  session.on("activity", (event) => {
    if (event.kind === "user_message") order.push(`user_message ${event.turnId}`);
  });
  session.on("delivery", (event) => {
    order.push(`delivery ${event.sendId}`);
    receipts.push(event);
  });
  const submit = (prompt: string) =>
    pty.dispatchHook(session.elwoodSessionId, {
      cwd,
      session_id: "codex-id",
      hook_event_name: "UserPromptSubmit",
      prompt,
      turn_id: "native-turn",
    });
  return { session, order, receipts, submit };
}

test("C-API-73 a Codex send is delivered under its hook's turn ID, after its user_message", async () => {
  const { session, order, receipts, submit } = await setup();
  await session.sendMessage(" first\nsecond ", { sendId: "caller-id" });
  await submit("first\nsecond");
  await expect.poll(() => receipts).toHaveLength(1);
  expect(receipts).toEqual([
    {
      elwoodSessionId: session.elwoodSessionId,
      agent: "codex",
      sendId: "caller-id",
      outcome: "delivered",
      turnId: "native-turn",
    },
  ]);
  expect(order).toEqual(["user_message native-turn", "delivery caller-id"]);
});

test("C-API-73 a resumed Codex session cannot track a send, so its receipt is untracked", async () => {
  const { session, receipts, submit } = await setup({ resumed: true });
  await session.sendMessage(" resumed ", { sendId: "resumed-id" });
  await expect
    .poll(() => receipts)
    .toMatchObject([
      { sendId: "resumed-id", agent: "codex", outcome: "unconfirmed", reason: "untracked" },
    ]);
  await submit("resumed");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(receipts).toHaveLength(1);
});

test("C-API-73 a blank Codex send cannot be attributed to a native prompt", async () => {
  const { session, receipts } = await setup();
  await session.sendMessage("  ", { sendId: "blank" });
  await expect
    .poll(() => receipts)
    .toMatchObject([{ sendId: "blank", outcome: "unconfirmed", reason: "untracked" }]);
});

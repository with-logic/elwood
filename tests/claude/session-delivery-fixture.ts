/** Observe Claude receipt ordering through the authenticated fake-session fixture (C-API-73). */
import { onTestFinished } from "vitest";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

export async function setupClaudeReceipt() {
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

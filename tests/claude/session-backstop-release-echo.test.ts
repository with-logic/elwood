/**
 * After the backstop's release, Claude echoes Elwood's own staged paste in its composer, its
 * cursor right after it. A message that quotes a startup-denylist phrase is no listed screen,
 * so its paste and Enter each go once (PRD §5.3, §5.4, C-API-76).
 */
import { expect, test, vi } from "vitest";
import { paste, start, unknown } from "./backstop-harness.ts";

const message = "Why did Select login method: show up?";

test("C-API-76 Claude's echo of a held message quoting a listed phrase does not hold its Enter", async () => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage(message);
  await paint(unknown);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(writes()).toEqual([paste(message)]);
  // The composer echoes the message, and the cursor stays right after it.
  await paint(`${unknown}${message}`);
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([paste(message), "\r"]);
  expect(session.status).not.toBe("blocked");
});

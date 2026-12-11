/** A real Claude composer can hold a draft quoting a startup message (C-API-76). */
import { expect, test, vi } from "vitest";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { paste, start } from "./backstop-harness.ts";

const message = "Why did Select login method: show up?";

test("C-API-76 Claude's echo of a held message quoting a listed phrase does not hold its Enter", async () => {
  const { session, paint, writes } = await start({ initialSize: { cols: 200, rows: 40 } });
  const sent = session.sendMessage(message);
  await paint(claudeTty(claudeComposer));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(writes()).toEqual([paste(message)]);
  // The composer echoes the message, and the cursor stays right after it.
  await paint(claudeTty(claudeComposer.replace(/❯[^\n]+/, `❯ ${message}`)));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([paste(message), "\r"]);
  expect(session.status).not.toBe("blocked");
});

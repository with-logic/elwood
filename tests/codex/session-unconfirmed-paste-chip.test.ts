/** Distinguish a Codex successor's native paste chip from the predecessor (C-API-73). */
import { expect, test, vi } from "vitest";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

const chip = "[Pasted Content 1001 chars]";
const payload = "b".repeat(1001);
const empty = codexTty(codexSmallComposer);

test.each([
  { description: "a distinct chip", predecessor: "short", requiresRepaint: false },
  {
    description: "another paste of the same size",
    predecessor: "a".repeat(1001),
    requiresRepaint: true,
  },
  { description: "a literal copy of the chip label", predecessor: chip, requiresRepaint: true },
])("C-API-73 verifies a large successor after $description", async ({
  predecessor,
  requiresRepaint,
}) => {
  const { session, writes, paint } = await start();
  await paint(empty);
  await becomeReady(session.elwoodSessionId, session.cwd);

  const first = session.sendPrompt(predecessor, { inputTarget: "unchecked" });
  const next = session.sendPrompt(payload, { inputTarget: "unchecked" });
  await vi.advanceTimersByTimeAsync(150);
  await first;
  await vi.advanceTimersByTimeAsync(5_020);

  if (requiresRepaint) {
    expect(writes()).toEqual([paste(predecessor), "\r"]);
    await paint(empty);
    await vi.advanceTimersByTimeAsync(20);
  }
  expect(writes()).toEqual([paste(predecessor), "\r", paste(payload)]);
  const marked = codexTty(codexSmallComposer.replace("Ask Codex to do anything", chip));
  await paint(`${marked}\u001b[${chip.length + 3}G`);
  await vi.advanceTimersByTimeAsync(300);
  await next;
  expect(writes()).toEqual([paste(predecessor), "\r", paste(payload), "\r"]);
});

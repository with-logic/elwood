/** Distinguish a Codex successor's native paste chip from the predecessor (C-API-73). */
import { expect, test, vi } from "vitest";
import { composerClearKeys } from "../../src/core/input/constants.ts";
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

test.each([
  false,
  true,
])("C-API-73 a cancelled successor clears its verified draft (late paint: %s)", async (latePaint) => {
  const { session, writes, paint } = await start();
  await paint(empty);
  await becomeReady(session.elwoodSessionId, session.cwd);
  const first = session.sendPrompt("earlier", { inputTarget: "unchecked" });
  const controller = new AbortController();
  const next = session.sendPrompt("successor", {
    inputTarget: "unchecked",
    signal: controller.signal,
  });
  const outcome = next.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(150);
  await first;
  await vi.advanceTimersByTimeAsync(5_020);
  expect(writes()).toEqual([paste("earlier"), "\r", paste("successor")]);

  const occupied = codexTty(codexSmallComposer.replace("Ask Codex to do anything", "successor"));
  if (!latePaint) await paint(`${occupied}\u001b[12G`);
  controller.abort();
  if (latePaint) {
    await vi.advanceTimersByTimeAsync(500);
    expect(writes()).toEqual([paste("earlier"), "\r", paste("successor")]);
    await expect(outcome).resolves.toMatchObject({
      code: "submission_aborted",
      details: { dispatchStage: "paste" },
    });
    const later = session.sendMessage("later");
    await vi.advanceTimersByTimeAsync(500);
    expect(writes()).toEqual([paste("earlier"), "\r", paste("successor")]);
    await paint(`${occupied}\u001b[12G`);
    await vi.advanceTimersByTimeAsync(500);
    expect(writes()).toEqual([paste("earlier"), "\r", paste("successor"), composerClearKeys]);
    await paint(empty);
    await vi.advanceTimersByTimeAsync(500);
    await later;
    expect(writes()).toEqual([
      paste("earlier"),
      "\r",
      paste("successor"),
      composerClearKeys,
      paste("later"),
      "\r",
    ]);
    return;
  }
  await vi.advanceTimersByTimeAsync(500);
  expect(writes()).toEqual([paste("earlier"), "\r", paste("successor"), composerClearKeys]);
  await paint(empty);
  await vi.advanceTimersByTimeAsync(500);
  expect(await outcome).toMatchObject({
    code: "submission_aborted",
    details: { dispatchStage: "paste" },
  });
});

test.each([
  { name: "an ambiguous identical draft", previous: "next", fresh: false },
  { name: "a prior draft after fresh empty paint", previous: "earlier", fresh: true },
])("C-API-73 a successor does not press Enter on $name", async ({ previous, fresh }) => {
  const { session, writes, paint } = await start();
  await paint(empty);
  await becomeReady(session.elwoodSessionId, session.cwd);
  const first = session.sendPrompt(previous, { inputTarget: "unchecked" });
  const pending = session.sendPrompt("next", { inputTarget: "unchecked" });
  const outcome = pending.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(150);
  await first;
  if (fresh) await paint(empty);
  await vi.advanceTimersByTimeAsync(5_020);
  const beforeEnter = [paste(previous), "\r", paste("next")];
  expect(writes()).toEqual(beforeEnter);

  const draft = (text: string) =>
    `${codexTty(codexSmallComposer.replace("Ask Codex to do anything", text))}\u001b[${text.length + 3}G`;
  await paint(draft(previous));
  await vi.advanceTimersByTimeAsync(500);
  expect(writes()).toEqual(beforeEnter);
  if (fresh) {
    await paint(draft("next"));
    await vi.advanceTimersByTimeAsync(500);
    await expect(outcome).resolves.toBeUndefined();
    expect(writes()).toEqual([...beforeEnter, "\r"]);
  } else {
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await outcome).toMatchObject({
      code: "wait_timeout",
      details: { dispatchStage: "paste" },
    });
    expect(writes()).toEqual(beforeEnter);
  }
});

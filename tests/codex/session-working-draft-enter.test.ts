/** Bound and revoke a pending Codex working draft (C-API-56, C-API-76). */
import { expect, test, vi } from "vitest";
import { paste } from "./backstop-harness.ts";
import { composer, startWorkingSession } from "./working-composer-fixture.ts";

test("C-API-56 a caller edit revokes a held Enter even after the draft paints", async () => {
  const h = await startWorkingSession();
  await h.paint(composer());
  const send = h.session.sendGuidance("guidance");
  const rejected = expect(send).rejects.toMatchObject({ code: "wait_timeout" });
  await vi.advanceTimersByTimeAsync(1);
  await h.session.sendKeys("x");
  await h.paint(composer({ draft: "guidancex" }));
  await vi.advanceTimersByTimeAsync(500);
  await rejected;
  expect(h.writes()).toEqual([paste("guidance"), "x"]);
});

test("C-API-56 a cleared guidance draft cannot send recovery Enter into its identical successor", async () => {
  const h = await startWorkingSession();
  await h.paint(composer());
  const first = h.session.sendGuidance("repeat");
  const second = h.session.sendGuidance("repeat");
  void first.catch(() => {});
  void second.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "repeat" }));
  await vi.advanceTimersByTimeAsync(1_030);
  await first;
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(25);
  await h.paint(composer({ draft: "repeat", working: false }));
  await vi.advanceTimersByTimeAsync(100);
  expect(h.writes()).toEqual([paste("repeat"), "\r", paste("repeat")]);
  await vi.advanceTimersByTimeAsync(200);
  await second;
  expect(h.writes()).toEqual([paste("repeat"), "\r", paste("repeat"), "\r"]);
});

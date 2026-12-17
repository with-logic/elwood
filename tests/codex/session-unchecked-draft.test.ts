/** An explicit unchecked prompt can pass a native draft-clearance wait (C-API-80). */
import { expect, test, vi } from "vitest";
import { paste } from "./backstop-harness.ts";
import { composer, startWorkingSession } from "./working-composer-fixture.ts";

test("C-API-80 unchecked can pass a message that only holds a predecessor-clearance wait", async () => {
  const h = await startWorkingSession();
  await h.paint(composer());
  const first = h.session.sendGuidance("first");
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "first" }));
  await vi.advanceTimersByTimeAsync(150);
  await first;

  const held = h.session.sendMessage("queued");
  void held.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(50);
  expect(h.writes()).toEqual([paste("first"), "\r"]);
  const explicit = h.session.sendPrompt("override", { inputTarget: "unchecked" });
  await vi.advanceTimersByTimeAsync(350);
  expect(h.writes()).toEqual([paste("first"), "\r", paste("override"), "\r"]);
  await explicit;
  // The override replaced an unresolved guidance draft, so its receipt cannot be attributed.
  // The ordinary message waits for both its bounded confirmation and the empty repaint.
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(5_000);
  await h.paint(composer({ draft: "queued" }));
  await vi.advanceTimersByTimeAsync(350);
  await held;
  expect(h.writes()).toEqual([
    paste("first"),
    "\r",
    paste("override"),
    "\r",
    paste("queued"),
    "\r",
  ]);
});

test("C-API-80 unchecked preserves a held message's original predecessor deadline", async () => {
  const h = await startWorkingSession();
  await h.paint(composer());
  const first = h.session.sendGuidance("first");
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "first" }));
  await vi.advanceTimersByTimeAsync(150);
  await first;
  const expired = expect(h.session.sendMessage("queued")).rejects.toMatchObject({
    code: "wait_timeout",
    details: { dispatchStage: "none" },
  });
  await vi.advanceTimersByTimeAsync(14_950);
  const explicit = h.session.sendPrompt("override", { inputTarget: "unchecked" });
  await vi.advanceTimersByTimeAsync(75);
  expect(h.writes()).toEqual([paste("first"), "\r", paste("override")]);
  await expired;
  await vi.advanceTimersByTimeAsync(200);
  await explicit;
  expect(h.writes()).toEqual([paste("first"), "\r", paste("override"), "\r"]);
});

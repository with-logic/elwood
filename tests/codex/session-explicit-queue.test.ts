/** Queue explicit running prompts on the native Tab route (C-API-73). */
import { expect, test, vi } from "vitest";
import { composerClearKeys } from "../../src/core/input/constants.ts";
import { paste } from "./backstop-harness.ts";
import { capturedComposer as composer, startWorkingSession } from "./working-composer-fixture.ts";

test("unchecked prompts use the working composer’s Tab and admit successors after clearance", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const first = h.session.sendPrompt("first", { inputTarget: "unchecked", startupWaitMs: 5_000 });
  const second = h.session.sendPrompt("second", { inputTarget: "unchecked", startupWaitMs: 5_000 });
  void Promise.all([first, second]).catch(() => {});

  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "first" }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("first"), "\t"]);
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(50);
  await first;
  expect(h.writes()).toEqual([paste("first"), "\t", paste("second")]);

  await h.paint(composer({ draft: "second" }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("first"), "\t", paste("second"), "\t"]);
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(6_000);
  await second;
  expect(h.warnings).not.toContainEqual(
    expect.objectContaining({ code: "prompt_start_unconfirmed" }),
  );
});

test("an unconsumed Tab clears its owned draft before the next send", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const send = (text: string) =>
    h.session.sendPrompt(text, { inputTarget: "unchecked", startupWaitMs: 5_000 });
  const first = expect(send("failed")).rejects.toMatchObject({
    code: "wait_timeout",
    details: { dispatchStage: "submitted" },
  });
  const next = send("next");
  void next.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "failed" }));
  await vi.advanceTimersByTimeAsync(15_250);
  expect(h.writes()).toEqual([paste("failed"), "\t", composerClearKeys]);

  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(100);
  await first;
  expect(h.writes()).toEqual([paste("failed"), "\t", composerClearKeys, paste("next")]);
  await h.paint(composer({ draft: "next" }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes().at(-1)).toBe("\t");
  await h.paint(composer());
  await next;
});

test("the failed Tab does not clear a caller's subsequent draft edit", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const send = h.session.sendPrompt("work", { inputTarget: "unchecked", startupWaitMs: 5_000 });
  const failed = expect(send).rejects.toMatchObject({ code: "wait_timeout" });
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "work" }));
  await vi.advanceTimersByTimeAsync(200);
  await h.session.sendKeys("x");
  await h.paint(composer({ draft: "workx" }));
  await vi.advanceTimersByTimeAsync(15_000);
  await failed;
  expect(h.writes()).toEqual([paste("work"), "\t", "x"]);
});

test("late native clearance releases a timed-out queue hold without clearing a replacement", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const send = (text: string) =>
    h.session.sendPrompt(text, { inputTarget: "unchecked", startupWaitMs: 5_000 });
  const first = expect(send("first")).rejects.toMatchObject({ code: "wait_timeout" });
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "first" }));
  await vi.advanceTimersByTimeAsync(200);
  await h.paint(composer({ draft: "replacement" }));
  await vi.advanceTimersByTimeAsync(15_000);
  await first;
  expect(h.writes()).toEqual([paste("first"), "\t"]);

  const second = send("second");
  void second.catch(() => {});
  await vi.advanceTimersByTimeAsync(50);
  expect(h.writes()).toEqual([paste("first"), "\t"]);
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(50);
  expect(h.writes()).toEqual([paste("first"), "\t", paste("second")]);
  await h.paint(composer({ draft: "second" }));
  await vi.advanceTimersByTimeAsync(200);
  await h.paint(composer());
  await second;
});

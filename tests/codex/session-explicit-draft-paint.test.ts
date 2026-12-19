/** Explicit working sends need a native draft paint before Enter (PRD §5.7). */
import { expect, test, vi } from "vitest";
import { composerClearKeys } from "../../src/core/input/constants.ts";
import { paste } from "./backstop-harness.ts";
import { capturedComposer as composer, startWorkingSession } from "./working-composer-fixture.ts";

test("only a fresh working draft, including a normalized large-paste chip, authorizes Enter", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const prompt = `${"🎈".repeat(1_000)}\r\n`;
  const send = h.session.sendPrompt(prompt, { inputTarget: "unchecked" });
  void send.catch(() => {});
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste(prompt)]);
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste(prompt)]);
  await h.paint(composer({ draft: "[Pasted Content 1002 chars]", queueHint: false }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste(prompt)]);
  await h.paint(composer({ draft: "[Pasted Content 1001 chars]", queueHint: false }));
  await vi.advanceTimersByTimeAsync(200);
  await send;
  expect(h.writes()).toEqual([paste(prompt), "\r"]);
});

test("a short scalar count cannot authenticate a large-paste chip", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const prompt = "🎈".repeat(600);
  const result = expect(
    h.session.sendPrompt(prompt, { inputTarget: "unchecked" }),
  ).rejects.toMatchObject({
    code: "wait_timeout",
  });
  void result.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "[Pasted Content 600 chars]", queueHint: false }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste(prompt)]);
  await vi.advanceTimersByTimeAsync(5_250);
  await result;
  expect(h.writes()).toEqual([paste(prompt)]);
});

test("an empty repaint before a late draft cannot release the next writer", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const first = expect(
    h.session.sendPrompt("delayed", { inputTarget: "unchecked" }),
  ).rejects.toMatchObject({ code: "wait_timeout", details: { dispatchStage: "paste" } });
  void first.catch(() => {});
  await vi.advanceTimersByTimeAsync(5_250);
  await first;
  await h.paint(composer());
  const successor = h.session.sendPrompt("next", { inputTarget: "unchecked" });
  void successor.catch(() => {});
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("delayed")]);
  await h.paint(composer({ draft: "delayed", queueHint: false }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("delayed"), composerClearKeys]);
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("delayed"), composerClearKeys, paste("next")]);
  await h.paint(composer({ draft: "next", queueHint: false }));
  await vi.advanceTimersByTimeAsync(200);
  await successor;
  expect(h.writes()).toEqual([paste("delayed"), composerClearKeys, paste("next"), "\r"]);
});

test("raw input revokes the pre-paint hold and reports a send error", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const interrupted = h.session.sendPrompt("interrupted", { inputTarget: "unchecked" });
  const failure = expect(interrupted).rejects.toMatchObject({
    code: "wait_timeout",
    message: "Raw input replaced the staged turn input.",
    details: { dispatchStage: "paste" },
  });
  void failure.catch(() => {});
  await vi.advanceTimersByTimeAsync(200);
  await h.session.sendKeys("caller");
  await h.paint(composer({ draft: "caller", queueHint: false }));
  await vi.advanceTimersByTimeAsync(200);
  await failure;
  expect(h.writes()).toEqual([paste("interrupted"), "caller"]);
  const next = h.session.sendPrompt("next", { inputTarget: "unchecked" });
  await vi.advanceTimersByTimeAsync(200);
  await next;
  expect(h.writes()).toEqual([paste("interrupted"), "caller", paste("next"), "\r"]);
});

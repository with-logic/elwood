/**
 * Coverage for the shared `[Image #N]` chip confirmation (PRD §5.3,
 * C-API-44/45/46): resolves on a count increase, rejects with
 * image_attach_failed on timeout or abort. Fake timers keep waits instant.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  countVisiblePromptChips,
  sendObservedImage,
  waitForImageChip,
} from "../../src/core/images/chip-wait.ts";

const opts = { settleMs: 10, timeoutMs: 100, pollMs: 20 };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("waitForImageChip (C-API-44)", () => {
  test("C-API-44 countVisiblePromptChips counts visible prompt rows, including history", () => {
    expect(countVisiblePromptChips("")).toBe(0);
    // Chips on the composer prompt line (Codex `›`/`»`, Claude `❯`) count.
    expect(countVisiblePromptChips("› [Image #1] [Image #2]")).toBe(2);
    expect(countVisiblePromptChips("❯ [Image #1] previous\n❯ ")).toBe(1);
    expect(countVisiblePromptChips("» [Image #1] [Image #2]")).toBe(2);
    // An empty composer prompt line (no chip yet) counts zero, not a crash.
    expect(countVisiblePromptChips("› ")).toBe(0);
    // A chip-like string on a NON-prompt line (assistant/transcript output) does not.
    const transcript = `assistant output: [Image #99]\n${"\n".repeat(20)}› composer`;
    expect(countVisiblePromptChips(transcript)).toBe(0);
  });

  test("C-API-44 does not confirm on a chip that appears only in non-composer output", async () => {
    // The chip string sits on an assistant line, never on the composer prompt line.
    const text = `assistant: [Image #1]${"\n".repeat(10)}› composer prompt`;
    const term = {
      settled: () => Promise.resolve(),
      renderFailed: false,
      sendInput: () => undefined,
      snapshot: () => ({ text }),
    };
    const done = waitForImageChip(term, 0, new AbortController().signal, opts);
    const settled = expect(done).rejects.toMatchObject({ code: "image_attach_failed" });
    await vi.runAllTimersAsync();
    await settled;
  });

  test.each([
    "›",
    "»",
    "❯",
  ])("C-API-44 %s resolves once the chip count rises above before", async (marker) => {
    let text = "";
    const term = {
      settled: () => Promise.resolve(),
      renderFailed: false,
      sendInput: () => undefined,
      snapshot: () => ({ text }),
    };
    const done = waitForImageChip(term, 0, new AbortController().signal, opts);
    text = `${marker} [Image #1]`;
    await vi.runAllTimersAsync();
    await expect(done).resolves.toBeUndefined();
  });

  test("C-API-44 rejects with image_attach_failed on timeout", async () => {
    const term = {
      settled: () => Promise.resolve(),
      renderFailed: false,
      sendInput: () => undefined,
      snapshot: () => ({ text: "" }),
    };
    const done = waitForImageChip(term, 0, new AbortController().signal, opts);
    const settled = expect(done).rejects.toMatchObject({ code: "image_attach_failed" });
    await vi.runAllTimersAsync();
    await settled;
  });

  test("C-API-44 rejects when aborted mid-wait", async () => {
    const term = {
      settled: () => Promise.resolve(),
      renderFailed: false,
      sendInput: () => undefined,
      snapshot: () => ({ text: "" }),
    };
    const controller = new AbortController();
    const done = waitForImageChip(term, 0, controller.signal, opts);
    const settled = expect(done).rejects.toMatchObject({ code: "image_attach_failed" });
    controller.abort();
    await vi.runAllTimersAsync();
    await settled;
  });
});

describe("sendObservedImage (C-API-37)", () => {
  const term = {
    settled: () => Promise.resolve(),
    renderFailed: false,
    sendInput: vi.fn(),
    snapshot: () => ({ text: "" }),
  };

  test("C-API-37 sends immediately when nothing is blocking", async () => {
    term.sendInput.mockClear();
    await sendObservedImage(term, "x", undefined, new AbortController().signal);
    expect(term.sendInput).toHaveBeenCalledWith("x");
  });

  test("C-API-80 cancels the preceding draft observer if the paste fails", async () => {
    const failure = new Error("paste failed");
    const release = vi.fn();
    const terminal = { ...term, sendInput: () => Promise.reject(failure) };
    const reader = {
      count: () => 1,
      observeClearance: () => ({ release, hasValidClearance: () => false }),
    };
    const done = sendObservedImage(terminal, "x", undefined, new AbortController().signal, reader);
    await expect(done).rejects.toBe(failure);
    expect(release).toHaveBeenCalledOnce();
  });

  test.each([
    "confirmation",
    "timeout",
    "abort",
  ])("C-API-80 releases the prior draft observer after %s", async (outcome) => {
    const release = vi.fn();
    const controller = new AbortController();
    const { signal } = controller;
    const count = vi.fn(() => 1);
    const reader = { count, observeClearance: () => ({ release, hasValidClearance: () => false }) };
    const before = await sendObservedImage(term, "x", undefined, signal, reader);
    expect(release).not.toHaveBeenCalled();
    const done = waitForImageChip(term, before, signal, opts);
    if (outcome === "confirmation") count.mockReturnValue(2);
    if (outcome === "abort") controller.abort();
    const checked =
      outcome === "confirmation"
        ? expect(done).resolves.toBeUndefined()
        : expect(done).rejects.toMatchObject({ code: "image_attach_failed" });
    await vi.runAllTimersAsync();
    await checked;
    expect(release).toHaveBeenCalledOnce();
  });

  test.each([0, undefined])("C-API-80 ignores late clearance (%s)", async (last) => {
    let cleared = false;
    const count = vi.fn<() => number | undefined>().mockReturnValueOnce(1).mockReturnValue(last);
    const observeClearance = () => ({ release: vi.fn(), hasValidClearance: () => cleared });
    const { signal } = new AbortController();
    const reader = { count, observeClearance };
    const before = await sendObservedImage(term, "x", undefined, signal, reader);
    const done = waitForImageChip(term, before, signal, opts);
    const details = { baselineSource: "composer", maxComposerChips: last ?? null };
    const checked = expect(done).rejects.toMatchObject({ code: "image_attach_failed", details });
    await vi.advanceTimersByTimeAsync(opts.settleMs + opts.timeoutMs - 1);
    cleared = true;
    await vi.runAllTimersAsync();
    await checked;
  });

  test("C-API-37 holds while blocked, then sends once cleared", async () => {
    term.sendInput.mockClear();
    let blocked = true;
    const done = sendObservedImage(term, "x", () => blocked, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(200);
    expect(term.sendInput).not.toHaveBeenCalled();
    blocked = false;
    await vi.runAllTimersAsync();
    await done;
    expect(term.sendInput).toHaveBeenCalledWith("x");
  });

  test("C-API-37 rejects with image_attach_failed if aborted while blocked", async () => {
    term.sendInput.mockClear();
    const controller = new AbortController();
    const done = sendObservedImage(term, "x", () => true, controller.signal);
    const settled = expect(done).rejects.toMatchObject({ code: "image_attach_failed" });
    controller.abort();
    await vi.runAllTimersAsync();
    await settled;
    expect(term.sendInput).not.toHaveBeenCalled();
  });

  test("C-API-37 does NOT write when abort lands as the dialog clears in the same poll", async () => {
    term.sendInput.mockClear();
    const controller = new AbortController();
    let blocked = true;
    const done = sendObservedImage(term, "x", () => blocked, controller.signal);
    // Simulate the race: within the same sleep the dialog clears AND the signal aborts.
    blocked = false;
    controller.abort();
    const settled = expect(done).rejects.toMatchObject({ code: "image_attach_failed" });
    await vi.runAllTimersAsync();
    await settled;
    expect(term.sendInput).not.toHaveBeenCalled(); // the post-loop recheck caught it
  });
});

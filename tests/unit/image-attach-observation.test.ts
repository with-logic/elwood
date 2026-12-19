/** Image observation owns the baseline and releases failed clipboard leases (C-API-44/46/56/80). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { attachClaudeImages } from "../../src/claude/attach-images.ts";
import { attachCodexImages } from "../../src/codex/images/attach.ts";
import { sendObservedImage, waitForImageChip } from "../../src/core/images/chip-wait.ts";

vi.mock("../../src/codex/images/clipboard.ts", () => ({
  clipboardImageSupported: () => true,
  snapshotClipboardText: () => Promise.resolve("prior"),
  setClipboardImage: () => Promise.resolve(),
  restoreClipboardText: () => Promise.resolve(true),
}));
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function fakeTerminal() {
  return {
    settled: () => Promise.resolve(),
    renderFailed: false,
    snapshot: () => ({ text: "› " }),
    sendInput: vi.fn(),
  };
}

test("C-API-80 caller input revokes an observed clearance between chip polls", async () => {
  const terminal = fakeTerminal();
  const ownership = new AbortController();
  const hasValidClearance = vi.fn(() => !ownership.signal.aborted);
  const count = vi.fn(() => 1);
  const reader = { count, observeClearance: () => ({ hasValidClearance, release: vi.fn() }) };
  const { signal } = new AbortController();
  const before = await sendObservedImage(terminal, "x", undefined, signal, reader);
  const options = { settleMs: 10, pollMs: 20, timeoutMs: 100 };
  const confirmed = vi.fn();
  count.mockReturnValue(0);
  const done = waitForImageChip(terminal, before, signal, options);
  void done.then(confirmed, () => undefined);
  await vi.advanceTimersByTimeAsync(options.settleMs);
  expect(hasValidClearance).toHaveReturnedWith(true);

  ownership.abort();
  count.mockReturnValue(1);
  await vi.advanceTimersByTimeAsync(options.pollMs);
  expect(confirmed).not.toHaveBeenCalled();

  count.mockReturnValue(2);
  await vi.runAllTimersAsync();
  await done;
  expect(confirmed).toHaveBeenCalledOnce();
});

for (const [agent, attach] of [
  ["claude", attachClaudeImages],
  ["codex", attachCodexImages],
] as const) {
  test(`C-API-80 the second ${agent} paste needs two chips after the first disappears`, async () => {
    const visible = vi.fn(() => 1);
    const reader = {
      // First paste, first confirmation, then an empty composer before paste two.
      samples: [0, 1, 0],
      count() {
        return this.samples.shift() ?? visible();
      },
      observeClearance: vi.fn(),
    };
    const term = fakeTerminal();
    const signal = new AbortController().signal;
    const confirmed = vi.fn();
    const paths = ["/a.png", "/b.png"];
    const done =
      agent === "claude"
        ? attach(term, paths, signal, undefined, reader)
        : attach(term, paths, signal, undefined, undefined, reader);
    void done.then(confirmed, () => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(term.sendInput).toHaveBeenCalledTimes(2);
    expect(visible).toHaveReturnedWith(1);
    expect(confirmed).not.toHaveBeenCalled();
    visible.mockReturnValue(2);
    await vi.runAllTimersAsync();
    await done;
    expect(confirmed).toHaveBeenCalledOnce();
  });

  for (const repaint of ["adds old chip", "clears old chip"] as const) {
    test(`C-API-44 ${agent} uses the observed baseline when pending output ${repaint}`, async () => {
      const rendered = Promise.withResolvers<void>();
      let text = repaint === "adds old chip" ? "› " : "› [Image #1]";
      const terminal = {
        settled: () => rendered.promise,
        renderFailed: false,
        snapshot: () => ({ text }),
        sendInput: vi.fn(() => {
          // A failed new paste adds nothing; a successful one paints a fresh chip.
          if (repaint === "clears old chip") text = "› [Image #1]";
        }),
      };
      const pending = attach(terminal, ["/image.png"], new AbortController().signal);
      const outcome = pending.then(
        () => "confirmed",
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(terminal.sendInput).not.toHaveBeenCalled();
      text = repaint === "adds old chip" ? "› [Image #1]" : "› ";
      rendered.resolve();
      await vi.runAllTimersAsync();
      if (repaint === "adds old chip")
        expect(await outcome).toMatchObject({ code: "image_attach_failed" });
      else expect(await outcome).toBe("confirmed");
    });
  }
}

test("C-API-46 a failed render releases the clipboard for another open session", async () => {
  const failedSession = new AbortController();
  const terminal = {
    settled: () => Promise.resolve(),
    renderFailed: true,
    snapshot: () => ({ text: "› " }),
    sendInput: vi.fn(),
  };
  let failed: unknown;
  const first = attachCodexImages(terminal, ["/failed.png"], failedSession.signal).catch(
    (error: unknown) => {
      failed = error;
    },
  );
  let chip = "› ";
  const nextTerminal = {
    settled: () => Promise.resolve(),
    renderFailed: false,
    snapshot: () => ({ text: chip }),
    sendInput: vi.fn(() => {
      chip = "› [Image #1]";
    }),
  };
  let complete = false;
  const second = attachCodexImages(nextTerminal, ["/next.png"], new AbortController().signal).then(
    () => {
      complete = true;
    },
  );
  try {
    await vi.advanceTimersByTimeAsync(300);
    expect(failed).toMatchObject({ code: "image_attach_failed" });
    expect(failedSession.signal.aborted).toBe(false);
    expect(terminal.sendInput).not.toHaveBeenCalled();
    expect(complete).toBe(true);
    expect(nextTerminal.sendInput).toHaveBeenCalledExactlyOnceWith("\u0016");
  } finally {
    failedSession.abort();
    await vi.runAllTimersAsync();
    await Promise.all([first, second]);
  }
});

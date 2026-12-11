/** Whole-prompt replay reattaches captured image bytes through real adapters (C-API-44/48). */

import { afterEach, expect, test, vi } from "vitest";
import { pasteSettleDelayMs } from "../../src/core/input/index.ts";
import { FALLBACK_QUIET_MS } from "../../src/core/simple/turn/defaults.ts";
import { AgentSessionBase } from "../../src/runtime/session/base.ts";
import { attachedImage } from "../fixtures/owned-turn/attachments.ts";
import { imageComposer } from "../fixtures/owned-turn/composer.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";

const clipboard = vi.hoisted(() => ({ path: "" }));
vi.mock("../../src/codex/images/clipboard.ts", async (original) => ({
  ...(await original<typeof import("../../src/codex/images/clipboard.ts")>()),
  clipboardImageSupported: () => true,
  snapshotClipboardText: () => Promise.resolve("old clipboard"),
  setClipboardImage: (path: string) => {
    clipboard.path = path;
    return Promise.resolve();
  },
  restoreClipboardText: () => Promise.resolve(true),
}));
afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
  clipboard.path = "";
});
const image = (tag: number) =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, tag]);

for (const agent of ["claude", "codex"] as const) {
  test(`C-API-48 ${agent} public image replay repeats attachment bytes and ordering`, async () => {
    const { helper, cwd, facade } = createFacadeFixture(agent, {
      initialSize: { cols: 200, rows: 35 },
    });
    const raw = await facade.start();
    if (!(raw instanceof AgentSessionBase)) throw new Error("Expected actual adapter");
    const pty = helper.ptys[0]!;
    const native = nativeHooks(agent, raw, cwd, pty);
    const attached: Buffer[] = [];
    const order: string[] = [];
    const paint = (count: number) => {
      const chips = Array.from({ length: count }, (_, i) => `[Image #${i + 1}]`).join(" ");
      pty.emitData(imageComposer(agent, chips, true, ""));
      return raw.terminal.settled();
    };
    const consumeInput = async () => {
      const rendered = paint(0);
      await vi.advanceTimersByTimeAsync(1);
      await rendered;
    };
    const submission = () => ({
      images: [Promise.withResolvers<void>(), Promise.withResolvers<void>()] as const,
      text: Promise.withResolvers<void>(),
    });
    let writes = submission();
    const finishSubmission = async () => {
      // Materialization and cleanup use real file I/O. Advance the chip and
      // paste settle timers only once the corresponding PTY write reaches us.
      // A missing write must time out inside the test so its finally closes the facade.
      const waitForWrite = (written: Promise<void>) =>
        vi.waitFor(() => written, { interval: 0, timeout: 5_000 });
      for (const image of writes.images) {
        await waitForWrite(image.promise);
        // Both chip settle windows have elapsed after 250 ms (Claude 150 ms, Codex 200 ms).
        await vi.advanceTimersByTimeAsync(250);
      }
      await waitForWrite(writes.text.promise);
      await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
    };
    const write = pty.write.bind(pty);
    vi.spyOn(pty, "write").mockImplementation((value) => {
      write(value);
      const attachment = attachedImage(value, clipboard.path);
      if (attachment) {
        attached.push(attachment.bytes);
        const index = (attached.length - 1) % writes.images.length;
        order.push(`image${index + 1}`);
        void paint(index + 1);
        writes.images[index]!.resolve();
      } else if (value === "\u001b[200~replay these images\u001b[201~") {
        order.push("text");
        writes.text.resolve();
      } else if (value === "\r") order.push("enter");
    });
    let result: Promise<string> | undefined;
    try {
      await native.ready();
      await raw.waitForStatus((status) => status === "ready", 5_000);
      vi.useFakeTimers();
      const first = image(1);
      const second = image(2);
      result = facade.send("replay these images", {
        images: [
          { data: first, format: "png" },
          { data: second, format: "png" },
        ],
        timeoutMs: 12_000,
      });
      void result.catch(() => undefined);
      first.fill(0);
      second.fill(0);
      const expected = ["image1", "image2", "text", "enter"];
      await finishSubmission();
      expect(order).toEqual(expected);
      writes = submission();
      // The composer consumed the initial write, but no native acceptance happened.
      // This is the actual public recovery trigger, not a manual replay submission.
      await consumeInput();
      raw.submitEvidence("hook_turn_ended");
      await vi.advanceTimersByTimeAsync(FALLBACK_QUIET_MS);
      await finishSubmission();
      expect(order).toEqual([...expected, ...expected]);
      expect(attached).toEqual(
        [image(1), image(2), image(1), image(2)].map((bytes) => Buffer.from(bytes)),
      );
      await native.submit("replayed-image-turn", "replay these images");
      await consumeInput();
      await native.stop("replayed-image-turn");
      await vi.advanceTimersByTimeAsync(FALLBACK_QUIET_MS);
      await expect(result).resolves.toBe("");
      expect(order).toHaveLength(8);
    } finally {
      vi.useRealTimers();
      await facade.close();
      if (result) await Promise.allSettled([result]);
    }
  }, 15_000);
}

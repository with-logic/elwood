/** An unchecked image uses native staging, dialog arbitration, and cancellation cleanup (C-API-80). */
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { startClaude, startCodex } from "../../src/index.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { imageComposer } from "../fixtures/owned-turn/composer.ts";
import { nativeHooks, prepareAdapter, resetAdapters } from "../fixtures/owned-turn/session.ts";
import { paintSettled } from "../helpers/paint-settled.ts";

const hooks = vi.hoisted(() => ({
  attachedClaude: undefined as (() => Promise<void>) | undefined,
  afterSet: undefined as (() => Promise<void>) | undefined,
  restore: vi.fn<(_value: string) => boolean>(),
}));
vi.mock("../../src/claude/attach-images.ts", async (load) => {
  const real = await load<typeof import("../../src/claude/attach-images.ts")>();
  return {
    ...real,
    attachClaudeImages: async (...args: Parameters<typeof real.attachClaudeImages>) => {
      await real.attachClaudeImages(...args);
      await hooks.attachedClaude?.();
    },
  };
});
vi.mock("../../src/codex/images/clipboard.ts", async (load) => ({
  ...(await load<typeof import("../../src/codex/images/clipboard.ts")>()),
  clipboardImageSupported: () => true,
  snapshotClipboardText: async () => "previous clipboard",
  setClipboardImage: async () => hooks.afterSet?.(),
  restoreClipboardText: async (value: string) => hooks.restore(value) ?? true,
}));
afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
  hooks.attachedClaude = undefined;
  hooks.afterSet = undefined;
  hooks.restore.mockReset();
});

const path = fileURLToPath(new URL("../fixtures/sample.png", import.meta.url));
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
const unknown = "\x1b[2J\x1b[H\x1b[?25h\x1b[?2004hAn unfamiliar native input surface";
const options = { inputTarget: "unchecked", images: [{ path }] } as const;
const clearKeys = "\x15\x0b";
const chip = "[Image #1]";

test("C-API-80 abort between the confirmed Claude chip and caption clears the cancelled image first", async () => {
  const { helper, cwd } = prepareAdapter("claude");
  const session = await startClaude({ cwd, initialSize: { cols: 200, rows: 35 } });
  const pty = helper.ptys[0]!;
  const image = imageComposer("claude", chip, true, "");
  const empty = imageComposer("claude", "", true, "");
  let confirmed = false;
  const release = Promise.withResolvers<void>();
  hooks.attachedClaude = () => {
    confirmed = true;
    return release.promise;
  };
  const write = pty.write.bind(pty);
  vi.spyOn(pty, "write").mockImplementation((value) => {
    write(value);
    if (value === paste(path)) pty.emitData(image);
  });

  try {
    pty.emitData(empty);
    await session.terminal.settled();
    await nativeHooks("claude", session, cwd, pty).ready();
    vi.useFakeTimers();
    await paintSettled(pty, session, unknown);
    const abort = new AbortController();
    const cancelled = expect(
      session.sendPrompt("discard this image", { ...options, signal: abort.signal }),
    ).rejects.toMatchObject({
      code: "submission_aborted",
      details: { dispatchStage: "paste" },
    });
    await vi.waitFor(() => expect(confirmed).toBe(true));
    expect(pty.writes).toEqual([paste(path)]);
    const next = session.sendPrompt("successor", { inputTarget: "unchecked" });
    void next.catch(() => undefined);
    abort.abort();
    release.resolve();
    await vi.advanceTimersByTimeAsync(200);
    expect(pty.writes).toEqual([paste(path), clearKeys]);

    await paintSettled(pty, session, empty);
    await vi.advanceTimersByTimeAsync(400);
    await Promise.all([cancelled, next]);
    expect(pty.writes).toEqual([paste(path), clearKeys, paste("successor"), "\r"]);
  } finally {
    release.resolve();
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-API-80 Codex restores the clipboard while an approval interrupts an unchecked attachment", async () => {
  const { helper, cwd } = prepareAdapter("codex");
  const session = await startCodex({ cwd, initialSize: { cols: 200, rows: 35 } });
  const pty = helper.ptys[0]!;
  const image = imageComposer("codex", chip, true, "");
  const empty = imageComposer("codex", "", true, "");
  hooks.afterSet = async () => {
    hooks.afterSet = undefined;
    await paintSettled(pty, session, codexCommandApprovalRender);
  };
  const write = pty.write.bind(pty);
  vi.spyOn(pty, "write").mockImplementation((value) => {
    write(value);
    if (value === "\x16") {
      expect(session.terminal.snapshot().text).toContain("An unfamiliar native input surface");
      pty.emitData(image);
    }
  });
  try {
    pty.emitData(empty);
    await session.terminal.settled();
    await nativeHooks("codex", session, cwd, pty).ready();
    vi.useFakeTimers();
    await paintSettled(pty, session, unknown);
    const send = session.sendPrompt("caption", options);
    void send.catch(() => undefined);
    await vi.waitFor(() => expect(hooks.restore).toHaveBeenCalledOnce());
    expect(pty.writes).toEqual([]);
    await paintSettled(pty, session, empty);
    await paintSettled(pty, session, unknown);
    await vi.advanceTimersByTimeAsync(800);
    await send;
    expect(pty.writes).toEqual(["\x16", paste("caption"), "\r"]);
    expect(hooks.restore).toHaveBeenCalledTimes(2);
    expect(hooks.restore).toHaveBeenLastCalledWith("previous clipboard");
  } finally {
    await session.teardown();
  }
});

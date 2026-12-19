/** An image stages the awaited draft before the caption does (PRD §5.3, C-API-56). */
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { withClipboardLock } from "../../src/codex/images/clipboard-lock.ts";
import { FALLBACK_QUIET_MS } from "../../src/core/simple/turn/defaults.ts";
import { AgentSessionBase } from "../../src/runtime/session/base.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { imageComposer } from "../fixtures/owned-turn/composer.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";
import { paintSettled } from "../helpers/paint-settled.ts";

const board = vi.hoisted(() => ({
  restore: vi.fn<typeof import("../../src/codex/images/clipboard.ts").restoreClipboardText>(
    async () => true,
  ),
  place: vi.fn<typeof import("../../src/codex/images/clipboard.ts").setClipboardImage>(() =>
    Promise.resolve(),
  ),
}));
vi.mock("../../src/codex/images/clipboard.ts", async (load) => ({
  ...(await load<typeof import("../../src/codex/images/clipboard.ts")>()),
  clipboardImageSupported: () => true,
  snapshotClipboardText: async () => "previous",
  setClipboardImage: board.place,
  restoreClipboardText: board.restore,
}));
afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
  board.restore.mockReset();
  board.place.mockReset();
});
const path = fileURLToPath(new URL("../fixtures/sample.png", import.meta.url));
async function finishImageSend(closing: Promise<void>, ...work: (Promise<unknown> | undefined)[]) {
  await vi.advanceTimersByTimeAsync(500);
  vi.useRealTimers();
  await closing;
  await Promise.allSettled(work);
}
const imageKey = `\x1b[200~${path}\x1b[201~`;
const pasteTimeout = { code: "wait_timeout", details: { dispatchStage: "paste" } };
async function readyFacade(agent: "claude" | "codex") {
  const initialSize = { cols: 200, rows: 35 };
  const { helper, cwd, facade } = createFacadeFixture(agent, { initialSize });
  const live = await facade.start();
  try {
    const pty = helper.ptys[0]!;
    const native = nativeHooks(agent, live, cwd, pty);
    const screen = (text = "") => imageComposer(agent, text, true, "");
    pty.emitData(screen());
    await live.terminal.settled();
    await native.ready();
    await live.waitForStatus((status) => status === "ready", 5_000);
    vi.useFakeTimers();
    const paint = (text = "") => paintSettled(pty, live, screen(text));
    const key = agent === "claude" ? imageKey : "\x16";
    return { facade, live, pty, native, paint, key };
  } catch (error) {
    await facade.teardown();
    throw error;
  }
}

test.each([
  ["claude", "send", "chip"],
  ["codex", "send", "chip"],
  ["claude", "send", "after Enter"],
  ["codex", "stream", "after Enter"],
  ["claude", "stream", "first chip with another image queued"],
  ["codex", "stream", "first chip with another image queued"],
  ["codex", "send", "restore"],
  ["codex", "stream", "restore"],
  ["claude", "send", "missing chip"],
  ["codex", "send", "caption hold"],
  ["codex", "send", "missing chip"],
] as const)("C-API-56 C-API-76 %s %s stops writes on raw takeover (%s)", async (agent, method, phase) => {
  const { facade, live, pty, paint, key } = await readyFacade(agent);
  const restore = Promise.withResolvers<boolean>();
  board.restore.mockImplementation(() => restore.promise);
  const holdRestore = phase === "restore" || phase === "caption hold";
  if (!holdRestore) restore.resolve(true);
  let pending: Promise<unknown> | undefined;
  let probe: Promise<void> | undefined;
  try {
    const multi = phase === "first chip with another image queued";
    const options = { images: multi ? [{ path }, { path }] : [{ path }] };
    const work =
      method === "send"
        ? facade.send("caption", options)
        : (async () => {
            for await (const event of facade.stream("caption", options)) void event;
          })();
    const settled = vi.fn<() => void>();
    pending = work.catch((error: unknown) => error).finally(settled);
    const writes = [key];
    await vi.waitFor(() => expect(pty.writes).toEqual(writes), { timeout: 5000 });
    if (holdRestore || phase === "after Enter") await paint("[Image #1]");
    if (holdRestore) await vi.waitFor(() => expect(board.restore).toHaveBeenCalledOnce());
    if (phase === "after Enter") {
      writes.push("\x1b[200~caption\x1b[201~", "\r");
      await vi.waitFor(() => expect(pty.writes).toEqual(writes), { timeout: 5000 });
      expect(settled).not.toHaveBeenCalled();
    }
    const entered = vi.fn(async () => {});
    if (phase === "restore") probe = withClipboardLock(entered);
    if (phase === "caption hold") {
      await paintSettled(pty, live, codexCommandApprovalRender);
      expect(live.status).toBe("blocked");
      restore.resolve(true);
      await vi.advanceTimersByTimeAsync(500);
      expect(pty.writes).toEqual([key]);
      live.terminal.xterm.input("x");
    } else if (method === "stream") await live.terminal.sendInput("x");
    else await live.sendKeys("x");
    if (agent === "codex" && phase === "chip") {
      await vi.advanceTimersByTimeAsync(500);
      expect(board.restore).not.toHaveBeenCalled();
      expect(settled).not.toHaveBeenCalled();
    }
    await paint(phase === "missing chip" ? "x" : "[Image #1] x");
    if (probe) {
      await vi.advanceTimersByTimeAsync(500);
      expect(settled).not.toHaveBeenCalled();
      expect(entered).not.toHaveBeenCalled();
      restore.resolve(true);
      await probe;
      expect(entered).toHaveBeenCalledOnce();
    }
    await vi.advanceTimersByTimeAsync(12_000);
    expect(pty.writes).toEqual([...writes, "x"]);
    if (agent === "codex") {
      expect(board.place).toHaveBeenCalledOnce();
      expect(board.restore).toHaveBeenCalledExactlyOnceWith("previous");
    }
    expect(settled).toHaveBeenCalledOnce();
    expect(await pending).toMatchObject({
      code: "wait_timeout",
      details: { dispatchStage: phase === "after Enter" ? "submitted" : "paste" },
      message: "Raw input replaced the staged turn input.",
    });
  } finally {
    restore.resolve(true);
    await finishImageSend(facade.teardown(), pending, probe);
  }
});

test.each(["claude", "codex"] as const)("C-API-56 %s takeover stops replay", async (agent) => {
  const { facade, live, pty, native, paint, key } = await readyFacade(agent);
  const send = facade.send("first", { images: [{ path }] }).catch((e: unknown) => e);
  const initial = [key, "\x1b[200~first\x1b[201~", "\r"];
  try {
    await vi.waitFor(() => expect(pty.writes).toEqual([key]), { timeout: 5000 });
    await paint("[Image #1]");
    await vi.waitFor(() => expect(pty.writes).toEqual(initial), { timeout: 5000 });
    await paint();
    if (agent === "codex") await native.stop("unaccepted");
    else {
      if (!(live instanceof AgentSessionBase)) throw new Error("Expected actual adapter");
      // End the unaccepted attempt without providing native Claude acceptance.
      live.submitEvidence("hook_turn_ended");
    }
    await vi.advanceTimersByTimeAsync(FALLBACK_QUIET_MS);
    await vi.waitFor(() => expect(pty.writes).toEqual([...initial, key]), { timeout: 5000 });
    await live.sendKeys("x");
    await paint("[Image #1] x");
    await vi.advanceTimersByTimeAsync(1000);
    expect(pty.writes).toEqual([...initial, key, "x"]);
    await expect(send).resolves.toMatchObject(pasteTimeout);
    expect(board.restore).toHaveBeenCalledTimes(agent === "codex" ? 2 : 0);
  } finally {
    await finishImageSend(facade.teardown(), send);
  }
});

test("C-API-46/56 takeover cancels a waiting clipboard lease without releasing the active one", async () => {
  const { facade, live, pty, paint } = await readyFacade("codex");
  const held = Promise.withResolvers<void>();
  let lease: Promise<void> | undefined;
  board.place.mockResolvedValueOnce().mockImplementationOnce(async () => {
    pty.emitData("\x1b[2J\x1b[HUnrecognized target");
    await live.terminal.settled();
  });
  const sent = facade.send("caption", { images: [{ path }, { path }] }).catch((e: unknown) => e);
  try {
    await vi.waitFor(() => expect(pty.writes).toEqual(["\x16"]), { timeout: 5000 });
    await paint("[Image #1]");
    await vi.waitFor(() => expect(board.restore).toHaveBeenCalledOnce());
    lease = withClipboardLock(() => held.promise);
    await paint("[Image #1]");
    await vi.advanceTimersByTimeAsync(500);
    await live.sendKeys("x");
    await vi.waitFor(() => sent, { timeout: 1000 });
    await expect(sent).resolves.toMatchObject(pasteTimeout);
    expect(pty.writes).toEqual(["\x16", "x"]);
    expect(board.place).toHaveBeenCalledTimes(2);
  } finally {
    held.resolve();
    await finishImageSend(facade.teardown(), sent, lease);
  }
});

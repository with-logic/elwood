/** Image input waits for a native composer after asynchronous attachment preparation (C-API-76). */
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { type ElwoodWarningEvent, startClaude, startCodex } from "../../src/index.ts";
import { imageComposer } from "../fixtures/owned-turn/composer.ts";
import { nativeHooks, prepareAdapter, resetAdapters } from "../fixtures/owned-turn/session.ts";
import { paintSettled } from "../helpers/paint-settled.ts";

const hooks = vi.hoisted(() => ({
  beforeClaude: undefined as (() => Promise<void>) | undefined,
  beforeSnapshot: undefined as (() => Promise<void>) | undefined,
  afterImage: undefined as (() => Promise<void>) | undefined,
  sets: vi.fn(),
  snapshots: vi.fn<() => string>(),
  restores: vi.fn<(text: string) => boolean>(),
}));
vi.mock("../../src/claude/attach-images.ts", async (original) => {
  const actual = await original<typeof import("../../src/claude/attach-images.ts")>();
  return {
    ...actual,
    attachClaudeImages: async (...args: Parameters<typeof actual.attachClaudeImages>) => {
      await hooks.beforeClaude?.();
      return actual.attachClaudeImages(...args);
    },
  };
});
vi.mock("../../src/codex/images/clipboard.ts", async (original) => ({
  ...(await original<typeof import("../../src/codex/images/clipboard.ts")>()),
  clipboardImageSupported: () => true,
  snapshotClipboardText: async () => {
    await hooks.beforeSnapshot?.();
    return hooks.snapshots() ?? "prior";
  },
  setClipboardImage: async (path: string) => {
    hooks.sets(path);
    await hooks.afterImage?.();
  },
  restoreClipboardText: (text: string) => Promise.resolve(hooks.restores(text) ?? true),
}));
afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
  hooks.beforeClaude = undefined;
  hooks.beforeSnapshot = undefined;
  hooks.afterImage = undefined;
  hooks.sets.mockReset();
  hooks.snapshots.mockReset();
  hooks.restores.mockReset();
});

const path = fileURLToPath(new URL("../fixtures/sample.png", import.meta.url));
const paste = (text: string) => `\u001b[200~${text}\u001b[201~`;

test.each([
  ["claude", "beforeClaude", 0],
  ["codex", "beforeSnapshot", 0],
  ["codex", "afterImage", 1],
] as const)("C-API-76 %s holds its image key when the target changes at %s", async (agent, phase, expectedSets) => {
  const { helper, cwd } = prepareAdapter(agent);
  const session = await (agent === "claude" ? startClaude : startCodex)({
    cwd,
    initialSize: { cols: 200, rows: 35 },
  });
  const pty = helper.ptys[0]!;
  const imageKey = agent === "claude" ? paste(path) : "\u0016";
  const paint = (draft = "") => imageComposer(agent, draft, true, "");
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  hooks[phase] = () => {
    entered.resolve();
    return release.promise;
  };
  const write = pty.write.bind(pty);
  vi.spyOn(pty, "write").mockImplementation((value) => {
    write(value);
    if (value === imageKey) pty.emitData(paint("[Image #1]"));
  });
  try {
    pty.emitData(paint());
    await session.terminal.settled();
    await nativeHooks(agent, session, cwd, pty).ready();
    const sent = session.sendMessage("caption", { images: [{ path }] });
    void sent.catch(() => undefined);
    await entered.promise;
    vi.useFakeTimers();
    await paintSettled(pty, session, "An unfamiliar approval");
    release.resolve();
    await vi.advanceTimersByTimeAsync(200);
    expect(pty.writes).toEqual([]);
    expect(hooks.sets).toHaveBeenCalledTimes(expectedSets);
    expect(hooks.restores).toHaveBeenCalledTimes(expectedSets);
    await paintSettled(pty, session, paint());
    await vi.advanceTimersByTimeAsync(1_000);
    await sent;
    expect(pty.writes).toEqual([imageKey, paste("caption"), "\r"]);
  } finally {
    release.resolve();
    vi.useRealTimers();
    await session.teardown();
  }
});

test.each([
  "claude",
  "codex",
] as const)("C-API-76 %s holds the second image across an unfamiliar target", async (agent) => {
  const { helper, cwd } = prepareAdapter(agent);
  const session = await (agent === "claude" ? startClaude : startCodex)({
    cwd,
    initialSize: { cols: 200, rows: 35 },
  });
  const pty = helper.ptys[0]!;
  const imageKey = agent === "claude" ? paste(path) : "\u0016";
  const paint = (draft = "") => imageComposer(agent, draft, true, "");
  const firstChip = "[Image #1]";
  // An unfamiliar overlay leaves the first chip on screen, so it can still confirm.
  const overlay = "\u001b7\u001b[20;1HUnfamiliar target\u001b8";
  hooks.snapshots.mockReturnValueOnce("original").mockReturnValue("intermediate");
  hooks.restores.mockReturnValueOnce(false).mockReturnValue(true);
  const warning = vi.fn();
  const events: { on(name: "warning", listener: (event: ElwoodWarningEvent) => void): unknown } =
    session;
  events.on("warning", warning);
  const write = pty.write.bind(pty);
  let images = 0;
  vi.spyOn(pty, "write").mockImplementation((value) => {
    write(value);
    if (value !== imageKey) return;
    images += 1;
    pty.emitData(images === 1 ? paint(firstChip) + overlay : paint(`${firstChip} [Image #2]`));
  });
  try {
    pty.emitData(paint());
    await session.terminal.settled();
    await nativeHooks(agent, session, cwd, pty).ready();
    vi.useFakeTimers();
    const sent = session.sendMessage("caption", { images: [{ path }, { path }] });
    void sent.catch(() => undefined);
    await vi.waitFor(() => expect(images).toBe(1));
    await vi.advanceTimersByTimeAsync(700);
    expect(session.terminal.snapshot().text).toContain("Unfamiliar target");
    expect(pty.writes).toEqual([imageKey]);
    if (agent === "codex") {
      expect(hooks.sets).toHaveBeenCalledOnce();
      expect(hooks.restores.mock.calls).toEqual([["original"]]);
      expect(warning).toHaveBeenCalledWith(
        expect.objectContaining({ code: "clipboard_restore_failed" }),
      );
    }
    await paintSettled(pty, session, paint(firstChip));
    await vi.advanceTimersByTimeAsync(1_000);
    await sent;
    expect(pty.writes).toEqual([imageKey, imageKey, paste("caption"), "\r"]);
    if (agent === "codex") {
      expect(hooks.snapshots).toHaveBeenCalledOnce();
      expect(hooks.restores.mock.calls).toEqual([["original"], ["original"]]);
    }
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-API-78 a forced Codex image prompt waits for the verified composer before clipboard access", async () => {
  const { helper, cwd } = prepareAdapter("codex");
  const session = await startCodex({ cwd, initialSize: { cols: 200, rows: 35 } });
  const pty = helper.ptys[0]!;
  const paint = (draft = "") => imageComposer("codex", draft, true, "");
  const write = pty.write.bind(pty);
  vi.spyOn(pty, "write").mockImplementation((value) => {
    write(value);
    if (value === "\u0016") pty.emitData(paint("[Image #1]"));
  });
  try {
    pty.emitData(paint());
    await session.terminal.settled();
    await nativeHooks("codex", session, cwd, pty).ready();

    vi.useFakeTimers();
    await paintSettled(pty, session, "\u001b[?25h\u001b[?2004hUnfamiliar native input");
    const sent = session.sendPrompt("caption", { inputTarget: "force", images: [{ path }] });
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(hooks.snapshots).not.toHaveBeenCalled();
    expect(hooks.sets).not.toHaveBeenCalled();
    expect(pty.writes).toEqual([]);

    vi.useRealTimers();
    pty.emitData(paint());
    await sent;
    expect(hooks.snapshots).toHaveBeenCalledOnce();
    expect(hooks.sets).toHaveBeenCalledOnce();
    expect(hooks.restores).toHaveBeenCalledExactlyOnceWith("prior");
    expect(pty.writes).toEqual(["\u0016", paste("caption"), "\r"]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

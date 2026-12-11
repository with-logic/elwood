/** Image input waits for a native composer after asynchronous attachment preparation (C-API-76). */
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { startClaude, startCodex } from "../../src/index.ts";
import { imageComposer } from "../fixtures/owned-turn/composer.ts";
import { nativeHooks, prepareAdapter, resetAdapters } from "../fixtures/owned-turn/session.ts";
import { paintSettled } from "../helpers/paint-settled.ts";

const hooks = vi.hoisted(() => ({
  beforeClaude: undefined as (() => Promise<void>) | undefined,
  beforeSnapshot: undefined as (() => Promise<void>) | undefined,
  afterImage: undefined as (() => Promise<void>) | undefined,
  sets: vi.fn(),
  restores: vi.fn(),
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
    return "prior";
  },
  setClipboardImage: async (path: string) => {
    hooks.sets(path);
    await hooks.afterImage?.();
  },
  restoreClipboardText: (text: string) => {
    hooks.restores(text);
    return Promise.resolve(true);
  },
}));
afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
  hooks.beforeClaude = undefined;
  hooks.beforeSnapshot = undefined;
  hooks.afterImage = undefined;
  hooks.sets.mockReset();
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

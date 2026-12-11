/** Replays raw input during a composer clear acknowledgment (PRD §5.3, C-API-56). */
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodAgentSession } from "../../src/core/agent-session.ts";
import { nativeFrameOutput, readNativeInputFrame } from "../fixtures/native-input-frame.ts";
import {
  type Agent,
  createFacadeFixture,
  nativeHooks,
  resetAdapters,
} from "../fixtures/owned-turn/session.ts";
import { codexComposer, codexTty } from "../fixtures/trust-composer.ts";

const claudeIdle = readNativeInputFrame(
  new URL("../fixtures/claude-2.1.310/named-empty-input.json", import.meta.url),
);
const clear = "\u0015\u000b";
const draft = "my draft";
const initial = "\u001b[200~displaced\u001b[201~";
const waiting = "\u001b[200~waiting\u001b[201~";
let close: (() => Promise<unknown>) | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await close?.();
  close = undefined;
  resetAdapters();
});

function claudeDraft() {
  const rows = claudeIdle.text.split("\n");
  rows[claudeIdle.cursorY] = `❯ ${draft}`;
  return nativeFrameOutput({
    ...claudeIdle,
    text: rows.join("\n"),
    cursorX: 2 + draft.length,
  });
}

const codexPaint = (text: string) => `\u001b[2J\u001b[H${codexTty(text)}`;
const frames = {
  claude: {
    cols: claudeIdle.cols,
    rows: claudeIdle.rows,
    idle: nativeFrameOutput(claudeIdle),
    draft: claudeDraft(),
  },
  codex: {
    cols: 100,
    rows: 30,
    idle: codexPaint(codexComposer),
    draft: codexPaint(codexComposer.replace("Ask Codex to do anything", draft)).replace(
      ";3H\u001b[?25h",
      `;${3 + draft.length}H\u001b[?25h`,
    ),
  },
};

async function awaitingClear(agent: Agent) {
  const { cols, rows, idle, draft: draftFrame } = frames[agent];
  const { facade, cwd, helper } = createFacadeFixture(agent, { initialSize: { cols, rows } });
  const live: ElwoodAgentSession = await facade.start();
  close = () => facade.teardown();
  const pty = helper.ptys[0]!;
  const hooks = nativeHooks(agent, live, cwd, pty);
  await hooks.ready();
  pty.emitData(idle);
  await live.terminal.settled();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  pty.failOnWrite = "\r";
  const displaced = live.sendMessage("displaced").catch((error: unknown) => error);
  const held = live.sendMessage("waiting");
  void held.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(200);
  pty.failOnWrite = undefined;
  const paint = async (data: string) => {
    pty.emitData(data);
    await vi.advanceTimersByTimeAsync(200);
  };
  return {
    live,
    pty,
    hooks,
    displaced,
    held,
    type: (text: string) => live.terminal.sendInput(Buffer.from(text)),
    paintIdle: () => paint(idle),
    paintDraft: () => paint(draftFrame),
  };
}

test.each([
  "claude",
  "codex",
] as const)("C-API-56 %s holds the next message when Stop precedes the caller's draft echo", async (agent) => {
  const h = await awaitingClear(agent);
  expect(h.pty.writes).toEqual([initial, clear]);
  await h.type(draft);
  expect(await h.displaced).toMatchObject({ code: "wait_timeout" });
  await h.hooks.stop("previous-turn");
  expect(h.live.status).toBe("ready");

  // This empty frame acknowledges the old clear. The caller's input has yet to echo.
  await h.paintIdle();
  expect(h.pty.writes).toEqual([initial, clear, draft]);
  await h.paintDraft();
  expect(h.pty.writes).toEqual([initial, clear, draft]);
  await h.paintIdle();
  expect(h.pty.writes).toEqual([initial, clear, draft, waiting, "\r"]);
  await h.held;
});

test.each([
  "claude",
  "codex",
] as const)("C-API-56 %s holds the next message when the caller's draft clears before Stop", async (agent) => {
  const h = await awaitingClear(agent);
  expect(h.pty.writes).toEqual([initial, clear]);
  await h.type(draft);
  expect(await h.displaced).toMatchObject({ code: "wait_timeout" });
  await h.paintDraft();
  await h.paintIdle();
  expect(h.pty.writes).toEqual([initial, clear, draft]);
  await h.hooks.stop("previous-turn");
  await vi.advanceTimersByTimeAsync(200);
  expect(h.pty.writes).toEqual([initial, clear, draft, waiting, "\r"]);
  await h.held;
});

test("C-API-56 typing from a ready listener cannot use that transition", async () => {
  const h = await awaitingClear("claude");
  h.live.on("status", ({ status }) => {
    if (status === "ready") h.live.terminal.xterm.input(draft);
  });
  await h.hooks.stop("previous-turn");
  expect(await h.displaced).toMatchObject({ code: "wait_timeout" });
  await h.paintDraft();
  await h.paintIdle();
  expect(h.pty.writes).toEqual([initial, clear, draft]);
});

test("C-API-56 a direct raw submission can be confirmed before its draft paints", async () => {
  const h = await awaitingClear("claude");
  await h.type(`${draft}\r`);
  expect(await h.displaced).toMatchObject({ code: "wait_timeout" });
  await h.hooks.submit("manual-turn", draft);
  await h.hooks.stop("manual-turn");
  await h.paintIdle();
  expect(h.pty.writes).toEqual([initial, clear, `${draft}\r`, waiting, "\r"]);
  await h.held;
});

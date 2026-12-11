/** Exercise shared holds through the real session input and fake PTY (C-ATTN-01/02). */
import { afterEach, expect, test, vi } from "vitest";
import { claudeScreenFactTableForTrustPolicy } from "../../src/claude/screen-table.ts";
import { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import type { ElwoodActivityEvent } from "../../src/core/activity/index.ts";
import { AttentionWatcher } from "../../src/core/attention.ts";
import { TurnStateWatcher } from "../../src/core/turn-state.ts";
import { startClaude } from "../../src/index.ts";
import { PermissionAttention } from "../../src/runtime/session/permission-attention.ts";
import { emptyComposer, imageComposer } from "../fixtures/owned-turn/composer.ts";
import { installFakes, ptys, resetFakes, showComposer, tempDir } from "./helpers.ts";
import { instructionsLoaded } from "./login-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

async function setup() {
  installFakes();
  const cwd = tempDir();
  const session = await startClaude({ cwd });
  if (!(session instanceof ClaudeSessionImpl)) throw new Error("Expected a real session");
  const pty = ptys[0]!;
  vi.useFakeTimers();
  const draw = async (data: string) => {
    pty.emitData(data);
    await vi.advanceTimersByTimeAsync(10);
    await session.terminal.settled();
  };
  const emitActivity = vi.fn<(event: ElwoodActivityEvent) => void>();
  const attention = new PermissionAttention(
    session,
    {
      agent: "claude",
      elwoodSessionId: session.elwoodSessionId,
      table: claudeScreenFactTableForTrustPolicy(true),
      attention: new AttentionWatcher(),
      turn: new TurnStateWatcher(),
      emitActivity,
    },
    "claude-permission-dialog",
  );
  try {
    showComposer(pty);
    await vi.advanceTimersByTimeAsync(10);
    await session.terminal.settled();
    await pty.dispatchHook(session.elwoodSessionId, instructionsLoaded(cwd));
    session.permissionAttention = attention;
    await draw(emptyComposer("claude"));
    return { session, pty, attention, draw, emitActivity };
  } catch (error) {
    vi.useRealTimers();
    await session.teardown();
    throw error;
  }
}

test("C-ATTN-01 a private pre-tool hold keeps even sendPrompt out until a fresh native interrupt", async () => {
  const { session, pty, attention, draw } = await setup();
  try {
    const decide = attention.begin("tool", { preTool: true });
    const queued = session.sendPrompt("after approval");
    void queued.catch(() => {});
    await draw(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);
    await session.terminal.sendInput("\u001b");
    const mixed = "\u001b[2J\u001b[H⎿  Interrupted\r\nesc to interrupt\r\n❯ ";
    await session.terminal.writeOutput(mixed);
    await vi.advanceTimersByTimeAsync(10);
    expect(attention.holdsInput).toBe(true);
    await draw(mixed);
    expect(attention.holdsInput).toBe(false);
    decide(true);
    await draw(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(1000);
    await queued;
    expect(pty.writes).toEqual(["\u001b", "\u001b[200~after approval\u001b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-ATTN-02 a composer repaint cannot release a newer private hold while another approval is published", async () => {
  const { session, attention, draw, emitActivity } = await setup();
  try {
    attention.begin("old")(true);
    const decide = attention.begin("next", { preTool: true });
    await draw("\u001b[2J\u001b[Hesc to interrupt\r\n❯ ");
    await draw(emptyComposer("claude"));
    expect(attention.holdsInput).toBe(true);
    expect(session.status).toBe("blocked");
    decide(true);
    expect(emitActivity).toHaveBeenCalledTimes(1);
    attention.complete("old", "hook", Date.now());
    expect(session.status).toBe("blocked");
    await draw("\u001b[2J\u001b[Hesc to interrupt\r\n❯ ");
    await draw(emptyComposer("claude"));
    expect(attention.holdsInput).toBe(false);
    expect(session.status).toBe("ready");
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-ATTN-02 a permission hold acquired after paste still withholds its Enter", async () => {
  const { session, pty, attention, draw } = await setup();
  try {
    const write = pty.write.bind(pty);
    vi.spyOn(pty, "write").mockImplementation((value) => {
      write(value);
      if (String(value).startsWith("\u001b[200~"))
        attention.begin("after-paste", { preTool: true });
    });
    const queued = session.sendPrompt("staged draft");
    void queued.catch(() => {});
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual(["\u001b[200~staged draft\u001b[201~"]);
    await draw(imageComposer("claude", "staged draft", false, ""));
    attention.complete("after-paste", "hook", Date.now());
    await vi.advanceTimersByTimeAsync(1000);
    await queued;
    expect(pty.writes).toEqual(["\u001b[200~staged draft\u001b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-ATTN-02 a pill first painted during a policy hold cannot become the draft identity", async () => {
  const { session, pty, attention, draw } = await setup();
  try {
    const prompt = "line one\nline two\nline three\nline four";
    const paste = `\x1b[200~${prompt}\x1b[201~`;
    const write = pty.write.bind(pty);
    vi.spyOn(pty, "write").mockImplementation((value) => {
      write(value);
      if (value === paste) attention.begin("after-paste", { preTool: true });
    });
    const queued = session.sendPrompt(prompt).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([paste]);

    await draw(imageComposer("claude", "[Pasted text #2 +3 lines]", false, ""));
    attention.complete("after-paste", "hook", Date.now());
    await vi.advanceTimersByTimeAsync(1_200);
    expect(await queued).toMatchObject({ code: "wait_timeout" });
    expect(pty.writes).toEqual([paste]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

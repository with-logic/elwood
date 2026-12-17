/** The raw session keeps the usual startup write gate for calls using unchecked (C-API-80). */
import { afterEach, expect, test, vi } from "vitest";
import { resumeClaude, resumeCodex, startClaude, startCodex } from "../../src/index.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { nativeHooks, prepareAdapter, resetAdapters } from "../fixtures/owned-turn/session.ts";

afterEach(resetAdapters);

test("C-API-80 raw Claude holds an unchecked prompt made before the first ready transition", async () => {
  const { helper, cwd } = prepareAdapter("claude");
  const session = await startClaude({ cwd, initialSize: { cols: 200, rows: 35 } });
  const pty = helper.ptys[0]!;
  try {
    vi.useFakeTimers();
    pty.emitData("\x1b[2J\x1b[H\x1b[?25h\x1b[?2004hAn unfamiliar startup screen");
    await vi.advanceTimersByTimeAsync(500);
    const sent = session.sendPrompt("wait for first readiness", { inputTarget: "unchecked" });
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);

    pty.emitData(emptyComposer("claude"));
    await nativeHooks("claude", session, cwd, pty).ready();
    await vi.advanceTimersByTimeAsync(500);
    await sent;
    expect(pty.writes).toEqual(["\x1b[200~wait for first readiness\x1b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

const unfamiliar = "\x1b[2J\x1b[H\x1b[?25l\x1b[?2004hUnfamiliar native input";
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;

test.each([
  ["claude", undefined, []],
  ["codex", undefined, []],
  ["claude", 1000, [paste("before resumed readiness"), "\r"]],
  ["codex", 1000, [paste("before resumed readiness"), "\r"]],
] as const)("C-API-80 resumed %s honors the unchecked startup wait %s", async (agent, waitMs, expectedWrites) => {
  const { helper, cwd } = prepareAdapter(agent);
  const original = await (agent === "claude" ? startClaude : startCodex)({ cwd });
  const launchPty = helper.ptys.at(-1)!;
  launchPty.emitData(emptyComposer(agent));
  await original.terminal.settled();
  const originalNative = nativeHooks(agent, original, cwd, launchPty);
  await originalNative.ready();
  await originalNative.submit("original-turn", "original conversation");
  await original.stop();

  const session = await (agent === "claude" ? resumeClaude : resumeCodex)({
    cwd,
    elwoodSessionId: original.elwoodSessionId,
  });
  const pty = helper.ptys.at(-1)!;
  try {
    vi.useFakeTimers();
    pty.emitData(unfamiliar);
    await vi.advanceTimersByTimeAsync(100);
    const prior = session.sendPrompt("before resumed readiness", {
      inputTarget: "unchecked",
      ...(waitMs === undefined ? {} : { startupWaitMs: waitMs }),
    });
    void prior.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);

    await vi.advanceTimersByTimeAsync(1000);
    expect(pty.writes).toEqual(expectedWrites);
    pty.emitData(emptyComposer(agent));
    await vi.advanceTimersByTimeAsync(600);
    expect(pty.writes).toEqual([paste("before resumed readiness"), "\r"]);
    await prior;

    pty.emitData(unfamiliar);
    await vi.advanceTimersByTimeAsync(100);
    const next = session.sendPrompt("after resumed readiness", { inputTarget: "unchecked" });
    void next.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(300);
    if (agent === "codex") {
      // Resume cannot attribute the preceding prompt. Even an override preserves its draft.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(pty.writes).toEqual([paste("before resumed readiness"), "\r"]);
      pty.emitData(emptyComposer(agent));
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(pty.writes).toEqual([
      paste("before resumed readiness"),
      "\r",
      paste("after resumed readiness"),
      "\r",
    ]);
    await next;
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

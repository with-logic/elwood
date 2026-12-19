/** Force preserves readiness and screen deadlines across the queue and resume paths (C-API-78). */
import { afterEach, expect, test, vi } from "vitest";
import { ControlQueue } from "../../src/core/control-queue/index.ts";
import { resumeClaude, resumeCodex, startClaude, startCodex } from "../../src/index.ts";
import { startCodexPromptSession } from "../codex/session-prompt-fixture.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { nativeHooks, prepareAdapter, resetAdapters } from "../fixtures/owned-turn/session.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { rewordedGate } from "../helpers/unknown-gate.ts";

afterEach(resetAdapters);

const liveInput = "\x1b[2J\x1b[H\x1b[?25h\x1b[?2004h";
const unfamiliar = `${liveInput}A native frame with unfamiliar input decorations`;
const force = { inputTarget: "force", sendId: "forced-lifecycle" } as const;
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;

test("C-API-78 a pending text-only force ignores an eligible screen deadline through queue admission", async () => {
  const { session, pty } = await startCodexPromptSession();
  const queue: unknown = Reflect.get(session, "controlQueue");
  if (!(queue instanceof ControlQueue)) throw new Error("Expected the real session queue.");
  const release = Promise.withResolvers<void>();
  const warning = vi.fn();
  session.on("warning", warning);
  try {
    vi.useFakeTimers();
    const exclusive = queue.runExclusive("list_models", () => release.promise);
    void exclusive.catch(() => undefined);
    pty.emitData(unfamiliar);
    await vi.advanceTimersByTimeAsync(100);
    const sent = session.sendPrompt("after the queue slot clears", force);
    const settled = vi.fn();
    void sent.then(settled, settled);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(warning).not.toHaveBeenCalled();
    expect(settled).not.toHaveBeenCalled();
    expect(pty.writes).toEqual([]);

    release.resolve();
    await exclusive;
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toEqual([paste("after the queue slot clears"), "\r"]);
    await sent;
  } finally {
    release.resolve();
    vi.useRealTimers();
  }
});

const gatedPrompt = "while the off-allowlist gate holds";

async function sendThroughGate(inputTargetTimeout: "default" | "never") {
  const { session, pty } = await startCodexPromptSession();
  const warning = vi.fn();
  session.on("warning", warning);
  vi.useFakeTimers();
  pty.emitData(liveInput + tty(rewordedGate));
  await vi.advanceTimersByTimeAsync(100);
  const sent = session.sendPrompt(gatedPrompt, { ...force, inputTargetTimeout });
  const settled = vi.fn();
  void sent.then(settled, settled);
  await vi.advanceTimersByTimeAsync(120_000);
  const warningsAtTwoMinutes = warning.mock.calls.map(([event]) => event);
  await vi.advanceTimersByTimeAsync(480_000);
  return { pty, session, sent, settled, warningsAtTwoMinutes };
}

test("C-API-78 force keeps the default deadline on a separately blocked unfamiliar gate", async () => {
  try {
    const { pty, session, sent, warningsAtTwoMinutes } = await sendThroughGate("default");
    expect(session.status).toBe("blocked");
    expect(warningsAtTwoMinutes).toContainEqual(expect.objectContaining({ check: "input_target" }));
    expect(pty.writes).toEqual([]);
    await expect(sent).rejects.toMatchObject({
      code: "wait_timeout",
      details: { dispatchStage: "none" },
    });
  } finally {
    vi.useRealTimers();
  }
});

test("C-API-78 force with indefinite screen expiry waits for the separately blocked gate", async () => {
  try {
    const { pty, session, sent, settled, warningsAtTwoMinutes } = await sendThroughGate("never");
    expect(session.status).toBe("blocked");
    expect(warningsAtTwoMinutes).toContainEqual(expect.objectContaining({ check: "input_target" }));
    expect(pty.writes).toEqual([]);
    expect(settled).not.toHaveBeenCalled();
    pty.emitData(emptyComposer("codex"));
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toEqual([paste(gatedPrompt), "\r"]);
    await sent;
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  "claude",
  "codex",
] as const)("C-API-78 %s force only applies after a resumed session reaches its first readiness", async (agent) => {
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
    const prior = session.sendPrompt("before resumed readiness", force);
    void prior.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);

    pty.emitData(emptyComposer(agent));
    await vi.advanceTimersByTimeAsync(600);
    expect(pty.writes).toEqual([paste("before resumed readiness"), "\r"]);
    await prior;

    pty.emitData(unfamiliar);
    await vi.advanceTimersByTimeAsync(100);
    const next = session.sendPrompt("after resumed readiness", force);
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

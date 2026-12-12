/** Force preserves readiness and screen deadlines across the queue and resume paths (C-API-78). */
import { afterEach, expect, test, vi } from "vitest";
import { ControlQueue } from "../../src/core/control-queue/index.ts";
import {
  ElwoodError,
  resumeClaude,
  resumeCodex,
  type SendPromptOptions,
  startClaude,
  startCodex,
} from "../../src/index.ts";
import { startCodexPromptSession } from "../codex/session-prompt-fixture.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import {
  createFacadeFixture,
  nativeHooks,
  prepareAdapter,
  resetAdapters,
} from "../fixtures/owned-turn/session.ts";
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

test.each([
  "default",
  "never",
] as const)("C-API-78 force with $0 screen expiry respects a separately blocked unfamiliar gate", async (policy) => {
  const { session, pty } = await startCodexPromptSession();
  const warning = vi.fn();
  session.on("warning", warning);
  try {
    vi.useFakeTimers();
    pty.emitData(liveInput + tty(rewordedGate));
    await vi.advanceTimersByTimeAsync(100);
    expect(session.status).toBe("blocked");
    const sent = session.sendPrompt("while the off-allowlist gate holds", {
      ...force,
      inputTargetTimeout: policy,
    });
    const settled = vi.fn();
    void sent.then(settled, settled);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(warning).toHaveBeenCalledWith(expect.objectContaining({ check: "input_target" }));
    await vi.advanceTimersByTimeAsync(480_000);
    expect(pty.writes).toEqual([]);

    if (policy === "default") {
      await expect(sent).rejects.toMatchObject({
        code: "wait_timeout",
        details: { dispatchStage: "none" },
      });
    } else {
      expect(settled).not.toHaveBeenCalled();
      pty.emitData(emptyComposer("codex"));
      await vi.advanceTimersByTimeAsync(300);
      expect(pty.writes).toEqual([paste("while the off-allowlist gate holds"), "\r"]);
      await sent;
    }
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

test("C-API-78 invalid runtime input targets reject before the facade starts or the raw session queues", async () => {
  const { facade, helper, cwd } = createFacadeFixture("claude");
  // Simulate an untyped JavaScript caller. Inherited object keys are invalid too.
  const invalid = { inputTarget: "constructor" } as unknown as SendPromptOptions;
  const expectInvalid = async (sent: Promise<void>) => {
    const rejection = expect(sent).rejects;
    await rejection.toBeInstanceOf(ElwoodError);
    await rejection.toMatchObject({ code: "invalid_input_target" });
  };
  await expectInvalid(facade.sendPrompt("before lazy launch", invalid));
  expect(helper.ptys).toHaveLength(0);

  const session = await facade.start();
  const pty = helper.ptys[0]!;
  try {
    await expectInvalid(session.sendPrompt("before readiness", invalid));
    pty.emitData(emptyComposer("claude"));
    await session.terminal.settled();
    await nativeHooks("claude", session, cwd, pty).ready();
    expect(session.status).toBe("ready");
    await expectInvalid(session.sendPrompt("after readiness", invalid));
    expect(pty.writes).toEqual([]);
  } finally {
    await facade.teardown();
  }
});

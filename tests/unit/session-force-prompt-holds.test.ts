/** Force retains safety holds and their deadlines on the native PTY (C-API-78). */
import { afterEach, expect, test, vi } from "vitest";
import { ImageCaptures } from "../../src/core/images/capture.ts";
import { capturedSend } from "../../src/core/simple/captured-input.ts";
import { InputTargetTimeout } from "../../src/runtime/readiness/input-target-timeout.ts";
import { setupClaudeReceipt } from "../claude/session-delivery-fixture.ts";
import { startCodexPromptSession } from "../codex/session-prompt-fixture.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { resetAdapters } from "../fixtures/owned-turn/session.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { FakeUnderlying } from "./simple-fakes.ts";

afterEach(resetAdapters);

const force = { inputTarget: "force", sendId: "forced-send" } as const;
const unfamiliar = "\x1b[2J\x1b[H\x1b[?25h\x1b[?2004hAn unfamiliar composer surface";
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;

test.each([
  ["cursor is hidden", "\x1b[?25l"],
  ["bracketed paste is disabled", "\x1b[?2004l"],
])("C-API-78 force waits on an unfamiliar frame when the %s", async (_name, control) => {
  const { session, pty } = await startCodexPromptSession();
  try {
    vi.useFakeTimers();
    pty.emitData(`${unfamiliar}${control}`);
    await vi.advanceTimersByTimeAsync(100);
    const sent = session.sendPrompt("when native text input is open", force);
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);
    pty.emitData(unfamiliar);
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toEqual([paste("when native text input is open"), "\r"]);
    await sent;
  } finally {
    vi.useRealTimers();
  }
});

test("C-API-78 Claude force withholds both writes from the recorded login-method chooser", async () => {
  const { session, pty } = await setupClaudeReceipt();
  try {
    vi.useFakeTimers();
    pty.emitData(
      `\x1b[2J\x1b[H\x1b[?25h\x1b[?2004h${tty(capturedFrame("claude-2.1.339/startup/login-method-100").trimEnd())}`,
    );
    await vi.advanceTimersByTimeAsync(100);
    const sent = session.sendPrompt("after the login picker", force);
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);

    pty.emitData(unfamiliar);
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toEqual([]);
    pty.emitData(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toEqual([paste("after the login picker"), "\r"]);
    await sent;
  } finally {
    vi.useRealTimers();
  }
});

test("C-API-78 Codex force retains expiry while native output never settles", async () => {
  const { session, pty } = await startCodexPromptSession();
  const settle = vi.fn();
  try {
    vi.useFakeTimers();
    pty.emitData(`\x1b[?2026h${unfamiliar}`);
    await vi.advanceTimersByTimeAsync(100);
    const sent = session.sendPrompt("wait for native render", force);
    void sent.then(settle, settle);
    await vi.advanceTimersByTimeAsync(599_999);
    expect(settle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ code: "wait_timeout" }));
    expect(pty.writes).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  "claude",
  "codex",
] as const)("C-API-78 %s force waits for the earlier raw draft", async (agent) => {
  const { session, pty } = await (agent === "claude"
    ? setupClaudeReceipt()
    : startCodexPromptSession());
  try {
    vi.useFakeTimers();
    const first = session.sendMessage("staged predecessor");
    await vi.advanceTimersByTimeAsync(300);
    await first;
    const draft = emptyComposer(agent).replace(
      /^[❯›][ \u00a0].*/m,
      (line) => `${line[0]} staged predecessor`,
    );
    pty.emitData(draft);
    await vi.advanceTimersByTimeAsync(100);
    expect(session.terminal.snapshot().text).toContain("staged predecessor");
    const sent = session.sendPrompt("after the draft clears", force);
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toEqual([paste("staged predecessor"), "\r"]);

    pty.emitData(emptyComposer(agent));
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toEqual([
      paste("staged predecessor"),
      "\r",
      paste("after the draft clears"),
      "\r",
    ]);
    await sent;
  } finally {
    vi.useRealTimers();
  }
});

test("C-API-78 a facade call made before its deferred start resolves retains verification", async () => {
  const launch = Promise.withResolvers<FakeUnderlying>();
  const live = Object.assign(new FakeUnderlying(), { everReady: true });
  const facade = { status: "starting" as const, start: () => launch.promise };
  const pending = capturedSend(new ImageCaptures(), facade, "sendPrompt", "before ready", force);
  launch.resolve(live);
  await pending;
  expect(live.args["sendPrompt"]).toEqual(["before ready", { sendId: "forced-send" }]);
});

test("C-API-78 force retains a draft deadline even when the current screen is unfamiliar", async () => {
  vi.useFakeTimers();
  const warn = vi.fn();
  const timeout = new InputTargetTimeout(warn);
  try {
    timeout.observe("screen", null);
    const sent = timeout.watch(
      undefined,
      ({ signal }) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
      { inputTarget: "force" },
    );
    const expired = expect(sent).rejects.toMatchObject({
      code: "wait_timeout",
      message:
        "Queued input expired while waiting for Codex to repaint its draft or empty composer.",
    });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(warn).not.toHaveBeenCalled();

    timeout.observe("screen", "draft");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(warn).toHaveBeenCalledExactlyOnceWith("draft");
    await vi.advanceTimersByTimeAsync(480_000);
    await expired;
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  ["cursor is hidden", "\x1b[?25l"],
  ["bracketed paste is disabled", "\x1b[?2004l"],
])("C-API-78 force holds Enter after paste when %s", async (_name, sequence) => {
  const { session, pty } = await startCodexPromptSession();
  try {
    vi.useFakeTimers();
    pty.emitData(unfamiliar);
    await vi.advanceTimersByTimeAsync(100);
    const sent = session.sendPrompt("retain one forced draft", force);
    void sent.catch(() => undefined);
    await vi.waitFor(() => expect(pty.writes).toEqual([paste("retain one forced draft")]));
    pty.emitData(sequence);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([paste("retain one forced draft")]);

    pty.emitData("\x1b[?25h\x1b[?2004h");
    await vi.advanceTimersByTimeAsync(500);
    await sent;
    expect(pty.writes).toEqual([paste("retain one forced draft"), "\r"]);
  } finally {
    vi.useRealTimers();
  }
});

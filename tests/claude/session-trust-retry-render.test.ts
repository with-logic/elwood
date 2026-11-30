/**
 * Trust retry never authorizes bytes from a stale render, nor from the frame read again when
 * the wait for Claude's repaint after a resize ends (C-TRUST-01, C-PTY-09).
 */
import { afterEach, expect, test, vi } from "vitest";
import { type ClaudeSessionApi, startClaude } from "../../src/index.ts";
import { resizeRepaintMs } from "../../src/terminal/resize-repaint.ts";
import { claudeTrust, tty } from "../fixtures/trust-composer.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const sessions: ClaudeSessionApi[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  vi.restoreAllMocks();
  resetFakes();
});
test.each([
  "staged",
  "failed",
])("C-TRUST-01 trust retries refuse %s replacement output", async (mode) => {
  installFakes();
  const session = await startClaude({ cwd: tempDir(), autotrust: true });
  sessions.push(session);
  vi.useFakeTimers();
  let renderedAt = 0;
  session.on("terminal:data", () => {
    renderedAt = Date.now();
  });
  ptys[0]!.emitData(`${tty(claudeTrust)}\r\n❯ 1. Yes, I trust this folder`);
  await vi.advanceTimersByTimeAsync(10);
  expect(ptys[0]!.writes).toEqual(["1\r"]);
  if (mode === "failed") {
    vi.spyOn(session.terminal.xterm, "write").mockImplementationOnce(() => {
      throw new Error("render failed");
    });
    ptys[0]!.emitData("\u001b[2J\u001b[HEnable elevated access?\r\n1. Yes\r\n2. No");
    await vi.advanceTimersByTimeAsync(500);
    expect(session.terminal.renderFailed).toBe(true);
  } else {
    await vi.advanceTimersByTimeAsync(renderedAt + 249 - Date.now());
    ptys[0]!.emitData("\u001b[2J\u001b[HEnable elevated access?\r\n1. Yes\r\n2. No");
    await vi.advanceTimersByTimeAsync(1);
  }
  expect(ptys[0]!.writes).toEqual(["1\r"]);
});

test("C-PTY-09 C-TRUST-01 a resize after the answer, before Claude's next screen, retypes nothing", async () => {
  installFakes();
  const session = await startClaude({ cwd: tempDir(), autotrust: true });
  sessions.push(session);
  vi.useFakeTimers();
  const gate = `${tty(claudeTrust)}\r\n❯ 1. Yes, I trust this folder`;
  ptys[0]!.emitData(gate);
  await vi.advanceTimersByTimeAsync(10);
  expect(ptys[0]!.writes).toEqual(["1\r"]);
  // Elwood's frame changes, and the wait for Claude's repaint ends, but Claude draws nothing.
  await session.resize({ cols: 100, rows: 30 });
  await vi.advanceTimersByTimeAsync(resizeRepaintMs + 1_000);
  expect(ptys[0]!.writes).toEqual(["1\r"]);
  // Output that still shows the gate is what a retype needs.
  ptys[0]!.emitData(`\u001b[2J\u001b[H${gate}`);
  await vi.advanceTimersByTimeAsync(500);
  expect(ptys[0]!.writes).toEqual(["1\r", "1\r"]);
});

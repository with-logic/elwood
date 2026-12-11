/**
 * Raw caller input owns the startup prompt on screen: automation writes nothing more to
 * it, so a retry never lands after the caller's keys (C-TRUST-01, C-CODEX-12).
 */
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { firstKeyDelayMs } from "../../src/codex/update-prompt.ts";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { folderAccess175, folderAccessFor, physicalPath } from "./launch-trust-frames.ts";

const sessions: CodexSessionApi[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

const screen = (path: string) =>
  `\u001b[2J\u001b[H${tty(readFileSync(new URL(path, import.meta.url), "utf8").trimEnd())}`;
/** The folder-access gate Codex 0.156.1 introduced and 0.164 still draws, for `cwd`. */
const folderAccess = (cwd: string) =>
  `\u001b[2J\u001b[H${tty(folderAccessFor(cwd, "codex-0.156.1/folder-access"))}`;
const hooks = screen("../fixtures/codex-0.154.0/hooks.txt");
const update = screen("../fixtures/codex-0.155.1/update-100x30.txt");
const composer = `\u001b[2J\u001b[H${codexTty(codexComposer)}`;

async function start(cols = 100) {
  installFakes({ supportsHookTrustBypass: false });
  const session = await startCodex({
    cwd: tempDir(),
    autotrust: true,
    initialSize: { cols, rows: 30 },
  });
  sessions.push(session);
  vi.useFakeTimers();
  return session;
}

test("C-TRUST-01 caller keys during a trust answer stop its retries and leave the gate to the caller", async () => {
  const session = await start();
  ptys[0]!.emitData(folderAccess(session.cwd));
  await vi.advanceTimersByTimeAsync(20);
  expect(ptys[0]!.writes).toEqual(["1\r"]);
  // Codex may already have taken the answer and drawn its composer while Elwood's frame
  // still shows the gate; a retry typed after these keys would submit them.
  await session.sendKeys("hello");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(ptys[0]!.writes).toEqual(["1\r", "hello"]);
  // A gate the caller owns that stays on screen past its budget is reported as blocked.
  await vi.advanceTimersByTimeAsync(5_000);
  expect(session.status).toBe("blocked");
  // Nor does the gate repainting after it left the frame return it to automation.
  ptys[0]!.emitData("\u001b[2J\u001b[H");
  await vi.advanceTimersByTimeAsync(20);
  ptys[0]!.emitData(folderAccess(session.cwd));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(ptys[0]!.writes).toEqual(["1\r", "hello"]);
});

test("C-TRUST-01 a draft typed while Folder access is stale stays unsubmitted in the composer", async () => {
  const session = await start(70);
  const pty = ptys[0]!;
  // The real CLI took the trust answer and switched to its composer. Elwood
  // still sees the gate for four seconds, including when the caller types.
  pty.emitData(`\u001b[2J\u001b[H${tty(folderAccess175(70, physicalPath(session.cwd)))}`);
  await vi.advanceTimersByTimeAsync(20);
  expect(pty.writes).toEqual(["1\r"]);
  const draft = "Reply with just: ok";
  expect(session.terminal.snapshot().text).toContain("Folder access");
  await session.sendKeys(draft);
  await vi.advanceTimersByTimeAsync(4_000);
  expect(pty.writes).toEqual(["1\r", draft]);
  const typed = capturedFrame("codex-0.174.0/composer/typed-70").trimEnd();
  pty.emitData(`\u001b[2J\u001b[H${codexTty(typed)}`);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(session.terminal.snapshot().text).toMatch(/^› Reply with just: ok\s*$/m);
  // After the first acceptance there was no Enter to submit the caller's text.
  expect(pty.writes).toEqual(["1\r", draft]);
});

test("C-TRUST-01 caller keys own only the gate on screen; the next gate is answered", async () => {
  const session = await start();
  await session.sendKeys("x"); // no gate yet: nothing to own
  ptys[0]!.emitData(folderAccess(session.cwd));
  await vi.advanceTimersByTimeAsync(20);
  expect(ptys[0]!.writes).toEqual(["x", "1\r"]);
  await session.sendKeys("1\r"); // the caller answers the gate itself
  ptys[0]!.emitData(composer);
  await vi.advanceTimersByTimeAsync(20);
  ptys[0]!.emitData(hooks);
  await vi.advanceTimersByTimeAsync(20);
  expect(ptys[0]!.writes).toEqual(["x", "1\r", "1\r", "2\r"]);
});

test("C-CODEX-12 caller keys during an update skip stop its retries; the next prompt is answered", async () => {
  const session = await start();
  ptys[0]!.emitData(update);
  await vi.advanceTimersByTimeAsync(firstKeyDelayMs + 20);
  expect(ptys[0]!.writes).toEqual(["2"]);
  // Codex may already have taken the skip and drawn its trust gate, where 2 is Quit,
  // while Elwood's frame still shows the update prompt.
  await session.sendKeys("hello");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(ptys[0]!.writes).toEqual(["2", "hello"]);
  await session.sendKeys("x"); // the cancelled attempt has nothing left to stop
  ptys[0]!.emitData(folderAccess(session.cwd));
  await vi.advanceTimersByTimeAsync(20);
  expect(ptys[0]!.writes).toEqual(["2", "hello", "x", "1\r"]);
});

test("C-CODEX-12 caller keys after the update leaves the screen own its redraw until a composer", async () => {
  const session = await start();
  ptys[0]!.emitData(update);
  await vi.advanceTimersByTimeAsync(firstKeyDelayMs + 20);
  expect(ptys[0]!.writes).toEqual(["2"]);
  // Elwood's frame can lose and regain a stale update while Codex is already elsewhere.
  ptys[0]!.emitData("\u001b[2J\u001b[H");
  await vi.advanceTimersByTimeAsync(1_000);
  await session.sendKeys("hello");
  ptys[0]!.emitData(update);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(ptys[0]!.writes).toEqual(["2", "hello"]);
  // A native composer resolves the prompt; a later update is a new one.
  ptys[0]!.emitData(composer);
  await vi.advanceTimersByTimeAsync(20);
  ptys[0]!.emitData(update);
  await vi.advanceTimersByTimeAsync(firstKeyDelayMs + 20);
  expect(ptys[0]!.writes).toEqual(["2", "hello", "2"]);
});

test("C-CODEX-12 caller keys during the first-key wait leave the update prompt to the caller", async () => {
  const session = await start();
  ptys[0]!.emitData(update);
  await vi.advanceTimersByTimeAsync(100);
  expect(ptys[0]!.writes).toEqual([]);
  // A host that answers the prompt itself: Elwood's own key must not follow it.
  await session.sendKeys("2");
  await vi.advanceTimersByTimeAsync(firstKeyDelayMs + 1_000);
  expect(ptys[0]!.writes).toEqual(["2"]);
});

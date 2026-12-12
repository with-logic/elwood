/** Replay the legacy Codex location row with the native renderer's clipping (C-TRUST-02). */
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { gateBudgetMs } from "../../src/core/trust/deadline.ts";
import {
  type CodexSessionApi,
  type ElwoodWarningEvent,
  resumeCodex,
  startCodex,
} from "../../src/index.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paintSettled } from "../helpers/paint-settled.ts";
import { dispatchReady, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const location = "> You are in ";
const capturePath = "/private/tmp/elwood-native-codex-CAPTURE/project";
const repoNote =
  "Note: You’re in a subdirectory of a Git project. Trusting will apply to the repository root:";
const sessions: CodexSessionApi[] = [];

function launchPath(pathRowCols = 100, wide = false) {
  const root = realpathSync.native(tempDir());
  const size = pathRowCols - location.length - root.length - 1;
  const leaf = wide ? `${"d".repeat(size - 2)}界` : "d".repeat(size);
  const child = join(root, leaf);
  mkdirSync(child);
  return child;
}

function legacyScreen(path: string, cols: number, repository?: string) {
  const frame = capturedFrame("codex-0.154.0/directory");
  const pathField = path.slice(0, cols - location.length);
  const disclosure = repository ? `\n\n  ${repoNote}\n  ${repository}` : "";
  return `\u001b[?2004h${tty(frame.replace(capturePath, pathField + disclosure).trimEnd())}`;
}

async function launch(cwd: string, initialSize = { cols: 100, rows: 30 }) {
  return observe(await startCodex({ cwd, autotrust: true, initialSize }));
}

function observe(session: CodexSessionApi) {
  sessions.push(session);
  vi.useFakeTimers();
  return { session, pty: ptys.at(-1)! };
}

beforeEach(installFakes);
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

test.each([
  [100, 100, false],
  [102, 100, false],
  [100, 100, true],
  [100, 99, false],
] as const)("C-TRUST-02 %i requested columns with a %i-column legacy row (wide glyph %s)", async (cols, pathRowCols, wide) => {
  const cwd = launchPath(pathRowCols, wide);
  const initialSize: { cols: number; rows: number } = { cols, rows: 30 };
  const { session, pty } = await launch(cwd, initialSize);
  initialSize.cols = 83;
  initialSize.rows = 41;
  await paintSettled(pty, session, legacyScreen(cwd, pty.size.cols));
  await vi.advanceTimersByTimeAsync(100);
  expect(pty.writes).toEqual(["1\r"]);
  expect(session.status).not.toBe("blocked");
  expect(pty.size).toEqual({ cols: 102, rows: 30 });
  await paintSettled(pty, session, codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(500);
  expect(session.status).toBe("ready");
  expect(pty.size).toEqual({ cols, rows: 30 });
  await session.resize({ cols: 108, rows: 32 });
  expect(pty.size).toEqual({ cols: 108, rows: 32 });
});

test("C-TRUST-02 the legacy repository note can wrap with an exact-fill launch path", async () => {
  const cwd = launchPath();
  const repository = dirname(cwd);
  execFileSync("git", ["init", "-q", repository]);
  const { session, pty } = await launch(cwd);
  await session.resize({ cols: 110, rows: 32 });
  expect(pty.size).toEqual({ cols: 110, rows: 32 });
  const latestSize = { cols: 100, rows: 35 };
  await session.resize(latestSize);
  latestSize.cols = 90;
  latestSize.rows = 40;
  await paintSettled(pty, session, legacyScreen(cwd, pty.size.cols, repository));
  await vi.advanceTimersByTimeAsync(100);
  expect(pty.writes).toEqual(["1\r"]);
  expect(session.status).not.toBe("blocked");
  expect(pty.size).toEqual({ cols: 102, rows: 35 });
  await paintSettled(pty, session, codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(500);
  expect(pty.size).toEqual({ cols: 100, rows: 35 });
});

test.each([
  ["a different last character", (cwd: string) => `${cwd.slice(0, -1)}x`],
  ["a suffix clipped at 100 columns", (cwd: string) => `${cwd}x`],
])("C-TRUST-02 a legacy trust prompt with %s is held", async (_, different) => {
  const cwd = launchPath();
  const other = different(cwd);
  mkdirSync(other);
  const { session, pty } = await launch(cwd);
  await paintSettled(pty, session, legacyScreen(other, pty.size.cols));
  await vi.advanceTimersByTimeAsync(gateBudgetMs + 200);
  expect(pty.writes).toEqual([]);
  expect(session.status).toBe("blocked");
});

test("C-API-39 a failed Codex restore warns and still submits queued input", async () => {
  const cwd = launchPath();
  const { session, pty } = await launch(cwd);
  const warnings = vi.fn<(warning: ElwoodWarningEvent) => void>();
  session.on("warning", warnings);
  await paintSettled(pty, session, legacyScreen(cwd, pty.size.cols));
  await vi.advanceTimersByTimeAsync(100);
  pty.resizeError = Object.assign(new Error("private detail"), { code: "EIO" });
  const sent = session.sendMessage("held during resize");
  void sent.catch(() => {});
  await paintSettled(pty, session, codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(pty.writes).toEqual(["1\r", "\u001b[200~held during resize\u001b[201~", "\r"]);
  await sent;
  expect(pty.size).toEqual({ cols: 102, rows: 30 });
  expect(warnings).toHaveBeenCalledWith(
    expect.objectContaining({
      agent: "codex",
      code: "resize_restore_failed",
      requestedCols: 100,
      requestedRows: 30,
      errorCode: "EIO",
      message: expect.not.stringContaining("private detail"),
    }),
  );
});

test("C-TRUST-02 the last caller size can keep the Codex bootstrap geometry", async () => {
  const cwd = launchPath();
  const { session, pty } = await launch(cwd);
  const resize = vi.spyOn(pty, "resize");
  await session.resize({ cols: 102, rows: 30 });
  await paintSettled(pty, session, legacyScreen(cwd, pty.size.cols));
  await vi.advanceTimersByTimeAsync(100);
  await paintSettled(pty, session, codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(500);
  expect(session.status).toBe("ready");
  expect(resize).toHaveBeenCalledExactlyOnceWith({ cols: 102, rows: 30 });
  expect(pty.size).toEqual({ cols: 102, rows: 30 });
});

test("C-API-39 a stopped Codex session rejects a resize during the trust bootstrap", async () => {
  const { session, pty } = await launch(launchPath());
  vi.useRealTimers();
  await session.stop();
  await expect(session.resize({ cols: 105, rows: 34 })).rejects.toMatchObject({
    code: "session_not_running",
  });
  expect(pty.size).toEqual({ cols: 102, rows: 30 });
});

test("C-TRUST-02 a resumed Codex session restores the requested size after legacy trust", async () => {
  const cwd = launchPath();
  const initial = await startCodex({ cwd });
  sessions.push(initial);
  await dispatchReady(initial.elwoodSessionId, cwd);
  await initial.stop();
  sessions.pop(); // The resumed session now owns cleanup for this record.

  const requestedSize = { cols: 100, rows: 30 };
  const { session, pty } = observe(
    await resumeCodex({
      cwd,
      elwoodSessionId: initial.elwoodSessionId,
      autotrust: true,
      initialSize: requestedSize,
    }),
  );
  expect(pty.size).toEqual({ cols: 102, rows: 30 });
  await paintSettled(pty, session, legacyScreen(cwd, pty.size.cols));
  await vi.advanceTimersByTimeAsync(100);
  expect(pty.writes).toEqual(["1\r"]);
  pty.emitData(`\u001b[2J\u001b[H${codexTty(codexComposer)}`);
  await vi.advanceTimersByTimeAsync(500);
  expect(session.status).toBe("ready");
  expect(pty.size).toEqual(requestedSize);
});

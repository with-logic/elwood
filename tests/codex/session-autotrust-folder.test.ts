/**
 * Under `autotrust`, a Codex session answers its workspace prompt only for its own launch
 * folder, at any width its path wraps to, and holds a complete prompt naming another folder
 * for a person. A prompt naming none gets no key and is held at the trust deadline
 * (PRD §5.4, C-TRUST-02).
 */
import { afterEach, expect, test, vi } from "vitest";
import { startCodex } from "../../src/index.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { folderAccessFor, legacyTrustFor, nativePath } from "./launch-trust-frames.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

const clear = "\u001b[2J\u001b[H";

/** Codex 0.175.0's Folder access `cols` wide, naming `path` wrapped as Codex wraps it. */
function folderAccess175(cols: 100 | 70 | 40, path: string): string {
  const lines = capturedFrame(`codex-0.175.0/trust/folder-access-w${cols}`).trimEnd().split("\n");
  const title = lines.findIndex((line) => line.trim() === "Folder access");
  const blank = lines.findIndex((line, row) => row > title && line.trim() === "");
  const width = cols - 4;
  const rows: string[] = [];
  for (let at = 0; at < path.length; at += width)
    rows.push(`  ${path.slice(at, at + width).padEnd(width)}`);
  return [...lines.slice(0, title + 1), ...rows, ...lines.slice(blank)].join("\n");
}

async function launch(cols = 100) {
  installFakes();
  const cwd = tempDir();
  const session = await startCodex({ cwd, autotrust: true, initialSize: { cols, rows: 30 } });
  return { cwd, session, pty: ptys[0]! };
}

test.each([
  100, 70, 40,
] as const)("C-TRUST-02 at %i columns the launch folder's Folder access is answered", async (cols) => {
  const { cwd, session, pty } = await launch(cols);
  const frame = folderAccess175(cols, nativePath(cwd));
  // The path wraps at 70 and 40 columns, as in the live captures: one row starts it.
  const pathRows = Math.ceil(nativePath(cwd).length / (cols - 4));
  expect([pathRows > 1, frame.split("\n").filter((line) => line.startsWith("  /")).length]).toEqual(
    [cols < 100, 1],
  );
  pty.emitData(clear + tty(frame));
  await expect.poll(() => pty.writes).toEqual(["1\r"]);
  expect(session.status).not.toBe("blocked");
});

test.each([
  ["0.175.0 Folder access", (other: string) => folderAccess175(100, nativePath(other))],
  ["0.164.0 Folder access", (other: string) => folderAccessFor(other)],
  ["legacy prompt", (other: string) => legacyTrustFor(other)],
])("C-TRUST-02 a complete %s naming another folder is held for a person", async (_, draw) => {
  const { session, pty } = await launch();
  pty.emitData(clear + tty(draw(tempDir())));
  await expect.poll(() => session.status).toBe("blocked");
  await session.terminal.settled();
  expect(pty.writes).toEqual([]);
});

test("C-TRUST-02 a Folder access naming no folder gets no key and is held at the deadline", async () => {
  const { cwd, session, pty } = await launch();
  vi.useFakeTimers();
  const named = folderAccessFor(cwd).split("\n");
  const noFolder = named.filter((line) => line.trim() !== nativePath(cwd)).join("\n");
  pty.emitData(clear + tty(noFolder));
  await vi.advanceTimersByTimeAsync(4_900);
  expect(pty.writes).toEqual([]);
  expect(session.status).not.toBe("blocked");
  await vi.advanceTimersByTimeAsync(200);
  expect([pty.writes, session.status]).toEqual([[], "blocked"]);
});

/** Clipped and complete native Codex 0.155.1 update menus (C-CODEX-12). */
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { firstKeyDelayMs } from "../../src/codex/update-prompt.ts";
import { isNonnegativeSafeInteger, isRecord } from "../../src/core/predicates.ts";
import { allStatusList } from "../../src/core/status-categories.ts";
import { startCodex } from "../../src/index.ts";
import { codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { installFakes, ptys, resetFakes, settleMs, tempDir } from "./helpers.ts";

afterEach(resetFakes);

function resizeFrames() {
  const capture: unknown = JSON.parse(
    readFileSync(
      new URL("../fixtures/codex-0.155.1/update-resize-100x1.json", import.meta.url),
      "utf8",
    ),
  );
  if (!(isRecord(capture) && Array.isArray(capture["frames"])))
    throw new Error("Missing resize frames");
  return capture["frames"].map((frame: unknown) => {
    if (!isRecord(frame)) throw new Error("Invalid resize frame");
    const { rows, text } = frame;
    const status = allStatusList.find((value) => value === frame["status"]);
    if (!isNonnegativeSafeInteger(rows) || rows === 0 || typeof text !== "string" || !status)
      throw new Error("Invalid resize dimensions, text or session status");
    return { rows, text, status };
  });
}

async function openUpdater() {
  installFakes({ version: "0.155.1" });
  const session = await startCodex({
    cwd: tempDir(),
    autoupdate: false,
    initialSize: { cols: 100, rows: 6 },
  });
  const pty = ptys.at(-1)!;
  const attention: string[] = [];
  session.on("activity", ({ kind, label }) => {
    if (kind === "attention") attention.push(label);
  });
  vi.useFakeTimers();
  const paint = async (rows: number, bytes: string) => {
    if (rows !== session.terminal.size.rows) await session.resize({ cols: 100, rows });
    pty.emitData(`\u001b[2J\u001b[H${bytes}`);
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs + settleMs);
  };
  return { session, pty, paint, attention };
}

test("C-CODEX-12 the 6→2→1→3→6 native updater holds a caller through every resize", async () => {
  const { session, pty, paint, attention } = await openUpdater();
  let settled = false;
  const queued = session.sendMessage("held by the updater").then(
    () => {
      settled = true;
    },
    (error: unknown) => {
      settled = true;
      return error;
    },
  );
  try {
    const frames = resizeFrames();
    expect(frames.map(({ rows }) => rows)).toEqual([6, 2, 1, 3, 6]);
    for (const { rows, text, status } of frames) {
      await paint(rows, tty(text));
      expect(session.status).toBe(status);
      expect(attention).toContain("codex-update-prompt");
      if (rows === 1) {
        expect(session.terminal.snapshot().text.trim()).toBe("");
        expect(attention).toContain("codex-unidentified-dialog");
      }
      expect(pty.writes).toEqual([]);
      expect(settled).toBe(false);
    }
    vi.useRealTimers();
    await session.kill();
    expect(await queued).toBeInstanceOf(Error);
    expect(pty.writes).toEqual([]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-CODEX-12 widening a clipped native offer sends only its visible Skip digit", async () => {
  const { session, pty, paint } = await openUpdater();
  try {
    await paint(6, tty(capturedFrame("codex-0.155.1/update-100x6").trimEnd()));
    expect(pty.writes).toEqual([]);
    await paint(30, tty(capturedFrame("codex-0.155.1/update-100x30").trimEnd()));
    expect(pty.writes).toEqual(["2"]);
    expect(session.status).toBe("blocked");
    await paint(
      30,
      codexTty(capturedFrame("codex-0.171.0/update/resume-skipped-composer").trimEnd()),
    );
    expect(session.status).toBe("ready");
    expect(pty.writes).toEqual(["2"]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

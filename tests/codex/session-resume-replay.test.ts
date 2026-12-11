/**
 * Replays real Codex 0.164.0 resume output through a resumed session: the CLI's
 * "Resuming session…" placeholder, its conversation load under a working title, and
 * the replayed transcript must not fabricate a turn after readiness (PRD §5.3,
 * C-TURN-03, C-API-28). `completed-turn` resumes a conversation whose last turn
 * committed; `uncommitted-turn` resumes one stopped before Codex wrote the turn's
 * completion, so the replay ends in "Conversation interrupted".
 */
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { codexReadinessEvidence } from "../../src/codex/screen/clearance.ts";
import { isRecord } from "../../src/core/predicates.ts";
import {
  type ElwoodSessionStatus,
  type ElwoodWarningEvent,
  resumeCodex,
  startCodex,
} from "../../src/index.ts";
import { resizeRepaintMs } from "../../src/terminal/resize-repaint.ts";
import { codexIdle } from "../fixtures/owned-turn/composer.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paintSettled } from "../helpers/paint-settled.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(resetFakes);

/** The captured PTY chunks, in delivery order; throws on a fixture of any other shape. */
function capturedChunks(name: string) {
  const url = new URL(`../fixtures/codex-0.164.0/resume/${name}.json`, import.meta.url);
  const parsed: unknown = JSON.parse(readFileSync(url, "utf8"));
  const chunks = isRecord(parsed) ? parsed["chunks"] : undefined;
  if (!Array.isArray(chunks) || chunks.length === 0)
    throw new Error(`${name}: expected non-empty chunks`);
  return chunks.map((chunk: unknown, index) => {
    if (!isRecord(chunk) || typeof chunk["data"] !== "string" || typeof chunk["atMs"] !== "number")
      throw new Error(`${name}: invalid timed PTY chunk ${index}`);
    return { data: chunk["data"], atMs: chunk["atMs"] };
  });
}

async function resume(readinessBackstopMs?: number) {
  installFakes();
  const cwd = tempDir();
  const original = await startCodex({ cwd });
  try {
    await ptys[0]!.dispatchHook(original.elwoodSessionId, {
      hook_event_name: "SessionStart",
      session_id: "codex-resume",
      cwd,
      source: "startup",
      model: "fixture",
    });
  } finally {
    await original.stop();
  }
  return resumeCodex({
    cwd,
    elwoodSessionId: original.elwoodSessionId,
    initialSize: { cols: 189, rows: 48 },
    ...(readinessBackstopMs !== undefined && { readinessBackstopMs }),
  });
}

test.each([
  "completed-turn",
  "uncommitted-turn",
])("C-API-28 C-TURN-03 Codex 0.164.0 resume (%s) reaches ready promptly without a phantom turn", async (name) => {
  const session = await resume();
  const statuses: string[] = [];
  vi.useFakeTimers();
  const start = Date.now();
  let composerAt: number | undefined;
  let readyAt: number | undefined;
  session.on("status", ({ status }) => {
    statuses.push(status);
    if (status === "ready") readyAt = Date.now();
  });
  session.on("terminal:data", () => {
    const frame = session.terminal.snapshot();
    if (codexReadinessEvidence(frame.text, frame.cols)) composerAt ??= Date.now();
  });
  try {
    // One captured PTY chunk per rendered frame, as the real CLI delivered them.
    for (const { data, atMs } of capturedChunks(name)) {
      await vi.advanceTimersByTimeAsync(Math.max(0, start + atMs - Date.now()));
      ptys[1]!.emitData(data);
      const drawn = session.terminal.settled();
      await vi.advanceTimersByTimeAsync(10);
      await drawn;
    }
    await vi.advanceTimersByTimeAsync(1_000);
    expect(composerAt).toBeDefined();
    expect(readyAt).toBeDefined();
    expect(readyAt! - composerAt!).toBeGreaterThanOrEqual(0);
    expect(readyAt! - composerAt!).toBeLessThan(2_000);
    expect(statuses).toEqual(["ready"]);
    expect(session.terminal.snapshot().text).not.toContain("Resuming session…");
  } finally {
    vi.useRealTimers();
    await session.stop();
  }
});

test.each([
  { output: "no output", paintsDuringResize: false },
  { output: "a hidden working frame", paintsDuringResize: true },
])("C-PTY-09 C-TURN-03 a resize with $output interrupts the resume quiet run", async ({
  paintsDuringResize,
}) => {
  const session = await resume();
  const pty = ptys[1]!;
  const working = "\u001b[2J\u001b[H• Working (3s • esc to interrupt)\r\n› ";
  const paint = async (frame: string) => {
    pty.emitData(frame);
    await session.terminal.settled();
  };
  try {
    await paint(codexIdle);
    await expect.poll(() => session.status).toBe("ready");
    // Four more quiet frames are one short of releasing replay suppression.
    for (let frame = 0; frame < 4; frame++) await paint(codexIdle);

    vi.useFakeTimers();
    await session.resize({
      cols: session.terminal.size.cols + 10,
      rows: session.terminal.size.rows,
    });
    if (paintsDuringResize) {
      pty.emitData(working);
      await vi.advanceTimersByTimeAsync(50);
      expect(session.terminal.snapshot().text).toContain("esc to interrupt");
      pty.emitData(codexIdle);
    }
    await vi.advanceTimersByTimeAsync(resizeRepaintMs);
    vi.useRealTimers();

    // The resize wake reads the quiet frame, but the remaining replay is still suppressed.
    await paint(working);
    expect(session.status).toBe("ready");
    for (let frame = 0; frame < 5; frame++) await paint(codexIdle);
    await paint(working);
    expect(session.status).toBe("running");
  } finally {
    vi.useRealTimers();
    await session.stop();
  }
});

test("C-API-28 C-API-76 a changed Codex resume label warns without releasing input into the resume placeholder", async () => {
  const backstopMs = 15_000;
  const session = await resume(backstopMs);
  const pty = ptys[1]!;
  const warnings: ElwoodWarningEvent["code"][] = [];
  const statuses: ElwoodSessionStatus[] = [];
  session.on("warning", ({ code }) => warnings.push(code));
  session.on("status", ({ status }) => statuses.push(status));
  vi.useFakeTimers();
  const queued = session.sendMessage("after resume");
  void queued.catch(() => undefined);
  try {
    const placeholder = capturedFrame("codex-0.172.0/update/resume-placeholder").trimEnd();
    expect(placeholder).toContain("Resuming session…");
    await paintSettled(
      pty,
      session,
      codexTty(placeholder.replace("Resuming session…", "Restoring conversation…")),
    );
    await vi.advanceTimersByTimeAsync(backstopMs + 1_000);
    expect(warnings).toContain("initial_ready_backstop");
    expect(statuses).not.toContain("ready");
    expect(pty.writes).toEqual([]);

    const ready = capturedFrame("codex-0.172.0/update/resume-skipped-composer").trimEnd();
    await paintSettled(pty, session, codexTty(ready));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(statuses).toContain("ready");
    expect(pty.writes).toEqual(["\u001b[200~after resume\u001b[201~", "\r"]);
    await queued;
  } finally {
    vi.useRealTimers();
    await session.stop();
  }
});

/** A session reaches `ready` on Codex's wrapped footer at its terminal's width (C-CODEX-26). */
import { afterEach, expect, test, vi } from "vitest";
import {
  type CodexSessionApi,
  type ElwoodSessionStatus,
  type ElwoodWarningEvent,
  type StartCodexOptions,
  startCodex,
} from "../../src/index.ts";
import { resizeRepaintMs } from "../../src/terminal/resize-repaint.ts";
import { codexFooterCaptures170 } from "../fixtures/codex-footer-captures/0.170.ts";
import type { CapturedFooter } from "../fixtures/codex-footer-captures/types.ts";
import { codexComposer, codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { type FakePty, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const sessions: CodexSessionApi[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

const boot = capturedFrame("codex-0.164.0/boot/boot-composer").trimEnd();
const wrapped = codexFooterCaptures170.filter((capture) => capture.wrapped);

/** Start a session `cols` wide, queue a prompt, and paint the capture after the boot composer. */
async function startAt(
  cols: number,
  capture: CapturedFooter,
  resizeTo?: number,
  options: Pick<StartCodexOptions, "reasoningEffort"> = {},
  lateDelivery = false,
  postResizeOutput?: string,
) {
  installFakes();
  const session = await startCodex({ ...options, cwd: tempDir(), initialSize: { cols, rows: 12 } });
  sessions.push(session);
  const pty: FakePty | undefined = ptys[0];
  if (pty === undefined) throw new Error("The session started no PTY.");
  const warnings: ElwoodWarningEvent[] = [];
  const statuses: ElwoodSessionStatus[] = [];
  const reports: string[] = [];
  session.on("warning", (warning) => warnings.push(warning));
  session.on("status", ({ status }) => statuses.push(status));
  session.on("activity", (event) => {
    if (event.kind === "attention" || event.kind === "unrecognized_startup")
      reports.push(`${event.kind} ${event.label}`);
  });
  // The startup warning gate opens on a real timer before this test takes over the clock.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  const settle = async (ms: number) => {
    const settled = session.terminal.settled();
    await vi.advanceTimersByTimeAsync(0);
    await settled;
    await vi.advanceTimersByTimeAsync(ms);
  };
  const sent = session.sendMessage("queued prompt");
  void sent.catch(() => {});
  pty.emitData(codexTty(boot));
  await settle(5_000);
  if (lateDelivery && resizeTo !== undefined) await session.resize({ cols: resizeTo, rows: 12 });
  pty.emitData(`\u001b[2J\u001b[H${codexTty(capture.rows.join("\n"))}`);
  if (!lateDelivery && resizeTo !== undefined) {
    await settle(0);
    await session.resize({ cols: resizeTo, rows: 12 });
    if (postResizeOutput !== undefined) pty.emitData(postResizeOutput);
    // No frame is settled until Codex's repaint has had time to land (C-PTY-09).
    await vi.advanceTimersByTimeAsync(resizeRepaintMs);
  }
  if (lateDelivery && resizeTo !== undefined) await vi.advanceTimersByTimeAsync(resizeRepaintMs);
  await settle(5_500);
  return { pty, warnings, statuses, reports, sent, settle };
}

test.each(
  wrapped,
)("C-CODEX-26 a $cols-column session types its queued prompt: $shape", async (capture) => {
  const { pty, warnings, statuses, sent } = await startAt(capture.cols, capture);
  expect(statuses).toEqual(["ready", "running"]);
  await sent;
  expect(pty.writes).toEqual(["\u001b[200~queued prompt\u001b[201~", "\r"]);
  expect(warnings).toEqual([]);
});

test.each(
  wrapped,
)("C-CODEX-26 C-ATTN-11 C-API-76 a footer captured narrower, drawn in a terminal four times as wide, holds the prompt past the backstop: $cols columns, $shape", async (capture) => {
  const { pty, warnings, statuses, reports, sent, settle } = await startAt(
    capture.cols * 4,
    capture,
  );
  // Past the deadline, a composer Elwood cannot verify is a startup screen it does not recognize.
  expect(statuses).toEqual(["blocked"]);
  const deadline = [
    "attention codex-unrecognized-startup",
    "unrecognized_startup initial_ready_deadline",
  ];
  expect(reports).toEqual(deadline);
  expect(pty.writes).toEqual([]);
  await vi.advanceTimersByTimeAsync(50_000);
  expect(pty.writes).toEqual([]);
  expect(statuses).toEqual(["blocked"]);
  pty.emitData(`\u001b[2J\u001b[H${codexTty(codexComposer)}`);
  await settle(1_000);
  await sent;
  expect(statuses).toEqual(["blocked", "ready", "running"]);
  expect(reports).toEqual([...deadline, "unrecognized_startup initial_ready_backstop"]);
  expect(pty.writes).toEqual(["\u001b[200~queued prompt\u001b[201~", "\r"]);
  expect(warnings.map((warning) => warning.code)).toEqual([
    "screen_unrecognized",
    "initial_ready_backstop",
  ]);
});

test("C-CODEX-26 a resize before the deadline preserves the captured footer width", async () => {
  const capture = wrapped[0]!;
  const { pty, statuses, sent, settle } = await startAt(capture.cols, capture, capture.cols * 2);
  expect(statuses).toEqual(["ready"]);
  expect(pty.writes).toEqual([]);
  const resized = codexFooterCaptures170.find(
    ({ cols, wrapped }) => cols === capture.cols * 2 && !wrapped,
  );
  const frame = resized?.rows.join("\n") ?? codexComposer.replace(/ · .*project$/, " · /tmp/p");
  pty.emitData(`\u001b[2J\u001b[H${codexTty(frame)}`);
  await settle(1_000);
  await sent;
  expect(pty.writes).toEqual(["\u001b[200~queued prompt\u001b[201~", "\r"]);
});

test("C-CODEX-26 C-ATTN-11 at the deadline, a footer Codex has not repainted since a resize keeps its width", async () => {
  const capture = wrapped[0]!;
  // The footer shows `default`, so readiness still waits for the requested effort.
  const { statuses, reports } = await startAt(capture.cols, capture, capture.cols * 2, {
    reasoningEffort: "low",
  });
  // Past the deadline, the footer waiting for the effort is Codex's own startup screen.
  expect(statuses).toEqual([]);
  expect(reports).toEqual([]);
});

test("C-CODEX-26 C-ATTN-11 old-width output delivered after a resize supplies no input evidence", async () => {
  const capture = wrapped[0]!;
  const { pty, statuses, reports, settle } = await startAt(
    capture.cols,
    capture,
    capture.cols * 2,
    {},
    true,
  );
  expect(statuses).toEqual([]);
  expect(reports).toEqual([]);
  expect(pty.writes).toEqual([]);

  pty.emitData("\u001b[2J\u001b[HAn unrecognized setup screen");
  await settle(0);
  expect(statuses).toEqual(["blocked"]);
  expect(reports).toContain("unrecognized_startup initial_ready_deadline");
  expect(pty.writes).toEqual([]);
});

test("C-PTY-09 C-CODEX-26 control-only bytes after resize cannot authorize startup input", async () => {
  const capture = wrapped[0]!;
  const { pty, statuses, settle, sent } = await startAt(
    capture.cols * 2,
    capture,
    capture.cols,
    {},
    false,
    "\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h",
  );
  expect(statuses).toEqual(["blocked"]);
  expect(pty.writes).toEqual([]);
  pty.emitData(`\x1b[2J\x1b[H${codexTty(capture.rows.join("\n"))}`);
  await settle(500);
  await sent;
  expect(statuses).toEqual(["blocked", "ready", "running"]);
  expect(pty.writes).toEqual(["\x1b[200~queued prompt\x1b[201~", "\r"]);
});

/**
 * Codex 0.174's boot composer, between its `─` rules, is Codex's own startup screen at the
 * readiness deadline, through the session's own wiring: the width of the terminal that drew
 * it reaches readiness (PRD §5.4, C-ATTN-11, C-CODEX-29).
 */
import { afterEach, expect, test, vi } from "vitest";
import {
  type CodexSessionApi,
  type ElwoodActivityEvent,
  type ElwoodSessionStatus,
  startCodex,
} from "../../src/index.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const sessions: CodexSessionApi[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

/** Real Codex 0.174.0 at 70 columns: header, rules and `? for shortcuts`, no status row. */
const boot = capturedFrame("codex-0.174.0/composer/boot-70").trimEnd();

test("C-CODEX-29 C-ATTN-11 Codex 0.174's ruled boot composer at the deadline is no unknown screen", async () => {
  installFakes();
  const session = await startCodex({ cwd: tempDir(), initialSize: { cols: 70, rows: 24 } });
  sessions.push(session);
  const statuses: ElwoodSessionStatus[] = [];
  const activities: ElwoodActivityEvent[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  session.on("activity", (event) => activities.push(event));
  // The startup warning gate opens on a real timer before this test takes over the clock.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  const paint = async () => {
    const settled = session.terminal.settled();
    ptys[0]!.emitData(`\u001b[2J\u001b[H${codexTty(boot)}`);
    await vi.advanceTimersByTimeAsync(0);
    await settled;
  };
  await paint();
  await vi.advanceTimersByTimeAsync(10_000);
  // A slow Codex repaints its boot composer after the deadline, before its status row.
  await paint();
  await vi.advanceTimersByTimeAsync(1_000);
  const reports = activities.filter(
    ({ kind }) => kind === "attention" || kind === "unrecognized_startup",
  );
  expect(reports).toEqual([]);
  expect(statuses).toEqual([]);
});

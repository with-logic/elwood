/**
 * A Codex `SessionStart` hook that arrives while a startup screen Elwood does not recognize
 * blocks the session waits for the verified composer, which then releases queued input
 * once (PRD §5.4, C-ATTN-11).
 */
import { afterEach, expect, test, vi } from "vitest";
import {
  type CodexSessionApi,
  type ElwoodActivityEvent,
  type ElwoodSessionStatus,
  type ElwoodWarningEvent,
  startCodex,
} from "../../src/index.ts";
import { resizeRepaintMs } from "../../src/terminal/resize-repaint.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { becomeReady, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { signIn, unmatchedSignIn } from "./sign-in-frames.ts";

const sessions: CodexSessionApi[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

async function startCodexSession() {
  installFakes();
  const cwd = tempDir();
  const session = await startCodex({ cwd });
  sessions.push(session);
  const statuses: ElwoodSessionStatus[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  const activities: ElwoodActivityEvent[] = [];
  session.on("activity", (event) => activities.push(event));
  const warnings: ElwoodWarningEvent[] = [];
  session.on("warning", (event) => warnings.push(event));
  // The startup warning gate opens on a real timer before this test takes over the clock.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  const paint = async (frame: string) => {
    ptys[0]!.emitData(`\u001b[2J\u001b[H${frame}`);
    const settled = session.terminal.settled();
    await vi.advanceTimersByTimeAsync(0);
    await settled;
  };
  return { session, cwd, statuses, activities, warnings, paint };
}

test("C-ATTN-11 a SessionStart hook during the block waits for the verified composer", async () => {
  const { session, cwd, statuses, paint } = await startCodexSession();
  const sent = session.sendMessage("held behind the sign-in screen");
  void sent.catch(() => {});
  await paint(tty(signIn));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(statuses).toEqual(["blocked"]);
  await becomeReady(session.elwoodSessionId, cwd);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(statuses).toEqual(["blocked"]);
  expect(ptys[0]!.writes).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(500);
  await sent;
  expect(statuses.slice(0, 2)).toEqual(["blocked", "ready"]);
  expect(ptys[0]!.writes).toEqual(["\u001b[200~held behind the sign-in screen\u001b[201~", "\r"]);
});

test("C-PTY-09 C-ATTN-11 a deadline inside a resize's repaint wait blocks once it ends", async () => {
  const { session, statuses, activities, paint } = await startCodexSession();
  await paint(tty(unmatchedSignIn));
  await vi.advanceTimersByTimeAsync(9_900);
  await session.resize({ cols: 40, rows: 30 });
  await vi.advanceTimersByTimeAsync(100);
  expect(statuses).toEqual([]);
  await vi.advanceTimersByTimeAsync(resizeRepaintMs - 100);
  expect(statuses).toEqual(["blocked"]);
  expect(activities.find(({ kind }) => kind === "unrecognized_startup")).toMatchObject({
    label: "initial_ready_deadline",
    text: session.terminal.snapshot().text.trimEnd(),
  });
});

test("C-PTY-09 C-API-28 a readiness hook waits for the resize repaint", async () => {
  const { session, cwd, statuses, paint } = await startCodexSession();
  await paint(codexTty(codexComposer));
  await session.resize({ cols: 130, rows: 34 });
  await becomeReady(session.elwoodSessionId, cwd);
  await vi.advanceTimersByTimeAsync(299);
  expect(statuses).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(statuses).toEqual(["ready"]);
});

test("C-PTY-09 the readiness backstop describes the frame after a resize settles", async () => {
  const { session, activities, warnings, paint } = await startCodexSession();
  // Not a sign-in screen: after one, every report would carry the fixed text, not
  // `replacement` (C-ATTN-06).
  await paint(tty(unmatchedSignIn));
  await vi.advanceTimersByTimeAsync(59_900);
  await session.resize({ cols: 40, rows: 30 });
  await vi.advanceTimersByTimeAsync(100);
  expect(warnings.map(({ code }) => code)).not.toContain("initial_ready_backstop");
  const replacement = "Waiting on startup configuration";
  ptys[0]!.emitData(`\x1b[2J\x1b[H${replacement}`);
  await vi.advanceTimersByTimeAsync(200);
  expect(warnings.filter(({ code }) => code === "initial_ready_backstop")).toHaveLength(1);
  expect(activities).toContainEqual(
    expect.objectContaining({
      kind: "unrecognized_startup",
      label: "initial_ready_backstop",
      text: replacement,
    }),
  );
});

test("C-PTY-09 a drag of more than one second does not strand the first Codex update key", async () => {
  const { session, paint } = await startCodexSession();
  await paint(tty("Update available! 0.153.3 -> 0.153.4\n› 1. Update now\n  2. Skip"));
  for (let rows = 40; rows < 50; rows++) {
    await session.resize({ cols: 120, rows });
    await vi.advanceTimersByTimeAsync(180);
    expect(ptys[0]!.writes).toEqual([]);
  }
  await vi.advanceTimersByTimeAsync(120);
  expect(ptys[0]!.writes).toEqual(["2"]);
});

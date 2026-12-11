/** Replay Codex's observed startup input mode and its captured boot and idle composers on a
 * fake PTY. The mode is meaningful only after launch handoff and while enabled. A boot frame
 * keeps queued input held even after output goes quiet (PRD §4.2, §5.3, C-API-28). */
import { expect, test, vi } from "vitest";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { startupPasteModes } from "../helpers/startup-paste-mode.ts";
import { paste, start } from "./backstop-harness.ts";

const enabled = startupPasteModes("codex-0.175.0/signals/plain-turn");
const boot = codexTty(capturedFrame("codex-0.174.0/composer/boot-70").trimEnd());
const idle = codexTty(capturedFrame("codex-0.174.0/composer/idle-70").trimEnd());

test("C-API-28 a post-handoff Codex input loop releases its first queued message only after the boot composer clears", async () => {
  const { session, paint, statuses, writes } = await start({ initialSize: { cols: 70, rows: 40 } });
  const queued = session.sendMessage("hello");
  void queued.catch(() => {});
  await paint(enabled + boot);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(statuses).not.toContain("ready");
  expect(writes()).toEqual([]);
  await paint(idle);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([paste("hello"), "\r"]);
  await queued;
});

test("C-PTY-10 C-API-28 a shell's paste mode and a CLI's reset leave the configured Codex composer waiting for a live enable", async () => {
  const { session, paintStartupFile, draw, paint, statuses, writes } = await start({
    initialSize: { cols: 70, rows: 40 },
  });
  await paintStartupFile(enabled);
  await paint(idle);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(statuses).not.toContain("ready");
  await draw(enabled);
  await vi.advanceTimersByTimeAsync(150);
  await draw("\u001b[?2004l");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(statuses).not.toContain("ready");
  await draw(enabled);
  await vi.advanceTimersByTimeAsync(400);
  await paint(idle);
  await vi.advanceTimersByTimeAsync(200);
  expect(statuses).not.toContain("ready");
  await vi.advanceTimersByTimeAsync(500);
  expect(session.status).toBe("ready");
  expect(writes()).toEqual([]);
});

test("C-API-28 a quiet Codex input loop waits for requested effort on an unknown or default footer", async () => {
  const { session, paint, statuses, writes } = await start({
    reasoningEffort: "low",
    initialSize: { cols: 70, rows: 40 },
  });
  const queued = session.sendMessage("hello");
  void queued.catch(() => {});
  // The hint is new copy, so the 0.174 capture no longer proves a configured footer.
  await paint(enabled + idle.replace("? for shortcuts", "new shortcut hint"));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(statuses).not.toContain("ready");
  await paint(idle);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(statuses).not.toContain("ready");
  expect(writes()).toEqual([]);
  await paint(idle.replace(" default · ", " low · "));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([paste("hello"), "\r"]);
  await queued;
});

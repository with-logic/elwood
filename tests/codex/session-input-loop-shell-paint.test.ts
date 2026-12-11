/** A login shell can paint a complete-looking composer before handoff. The CLI itself must
 * paint before its paste mode can release a message (PRD §4.2, §5.3, C-PTY-10, C-API-28). */
import { expect, test, vi } from "vitest";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";

test("C-API-28 a CLI enable over the shell's visible composer waits for fresh CLI paint and then 500 ms of quiet", async () => {
  const { session, paintStartupFile, draw, paint, statuses, writes } = await start({
    initialSize: { cols: 70, rows: 40 },
  });
  const queued = session.sendMessage("hello");
  void queued.catch(() => {});
  const composer = codexTty(capturedFrame("codex-0.174.0/composer/idle-70").trimEnd());
  await paintStartupFile(composer);
  await draw("\u001b[?2004h");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(statuses).not.toContain("ready");
  expect(writes()).toEqual([]);
  await paint(composer);
  await vi.advanceTimersByTimeAsync(499);
  expect(statuses).not.toContain("ready");
  expect(writes()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(statuses).toContain("ready");
  await vi.advanceTimersByTimeAsync(500);
  expect(writes()).toEqual([paste("hello"), "\r"]);
  await queued;
});

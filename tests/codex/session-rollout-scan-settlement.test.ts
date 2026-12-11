/** A queued prompt must wait for all currently committed Codex turns (§7A.3). */
import { appendFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { CodexTranscriptWatcher } from "../../src/codex/transcript/watcher.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { ptys } from "./helpers.ts";
import { recordedSuccessor } from "./rollout-successor.ts";
import { boundaries, launch } from "./rollout-turns-harness.ts";

test.each([
  "same scan",
  "partial line",
  "scan budget",
] as const)("C-CODEX-30 the successor's start in a %s keeps queued input suspended", async (placement) => {
  const { session, path, attach, append, poll, paint } = await launch();
  const previous = boundaries("plain-turn");
  const next = recordedSuccessor();
  await attach();
  append(previous.start);
  await poll();
  if (placement === "partial line")
    await paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
  const statuses: string[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  const queued = session.sendMessage("after both turns");
  void queued.catch(() => {});
  append(previous.end);
  const line = JSON.stringify(next.start);
  if (placement === "partial line") {
    appendFileSync(path, line.slice(0, -5));
    await poll();
    await paint(codexTty(codexComposer));
    expect(session.statusDecisions().at(-1)?.reason).toContain(
      "awaiting unread Codex rollout records",
    );
    expect(statuses).toEqual([]);
    expect(ptys[0]!.writes).toEqual([]);
    appendFileSync(path, `${line.slice(-5)}\n`);
  } else {
    if (placement === "scan budget") {
      // Newlines are inert records; this consumes all sixteen 256 KiB chunks without public events.
      const padding = `${" ".repeat(255 * 1024)}\n`;
      appendFileSync(path, padding.repeat(17));
    }
    append(next.start);
  }
  await vi.advanceTimersByTimeAsync(750);
  expect(statuses).toEqual([]);
  expect(ptys[0]!.writes).toEqual([]);
  append(next.end);
  await vi.advanceTimersByTimeAsync(600);
  await queued;
  expect(statuses[0]).toBe("ready");
  expect(ptys[0]!.writes).toEqual(["\x1b[200~after both turns\x1b[201~", "\r"]);
});

test.each([
  false,
  true,
])("C-CODEX-30 a failed final fallback scan reports recovery and releases input (buffered end %s)", async (bufferedEnd) => {
  const { session, attach, append, poll, stopHook } = await launch();
  const { start, end } = boundaries("plain-turn");
  await attach();
  append(start);
  await poll();
  const queued = session.sendMessage("after scan failure");
  void queued.catch(() => {});
  const warnings: string[] = [];
  session.on("warning", ({ code }) => warnings.push(code));
  await stopHook(start.payload.turn_id);
  await vi.advanceTimersByTimeAsync(749);
  if (bufferedEnd) append(end); // Poll recovery drains this record before stopping the watcher.
  using scan = vi.spyOn(CodexTranscriptWatcher.prototype, "scan");
  scan.mockImplementationOnce(() => {
    throw new Error("injected reader fault");
  });
  await vi.advanceTimersByTimeAsync(601);
  expect(warnings).toContain("transcript_poll_stopped");
  expect(ptys[0]!.writes.length).toBeGreaterThan(0);
  await queued;
  expect(ptys[0]!.writes).toEqual(["\x1b[200~after scan failure\x1b[201~", "\r"]);
});

/**
 * Replays a real Claude 2.1.310 fresh-folder launch whose composer painted 8.9 s after
 * the trust dialog: autotrust answered within a second, the dialog was erased, and the
 * screen stayed blank, then showed only the banner, while Claude booted. That boot is not
 * a human decision, so it must not surface as `blocked` or attention (C-ATTN-03,
 * C-TRUST-01), while queued input stays held until the composer (C-API-28). The answer
 * is reported once, when the composer verifies it (C-CLAUDE-10, C-TRUST-01).
 */
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { type ClaudeSessionApi, type ElwoodSessionStatus, startClaude } from "../../src/index.ts";
import { isTerminalProtocolReply } from "../e2e/terminal-protocol-reply.ts";
import { folderTrustScreenVisible } from "../e2e/trust-screens.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

type Chunk = { readonly atMs: number; readonly data: string };

function isChunk(value: unknown): value is Chunk {
  return (
    typeof value === "object" &&
    value !== null &&
    "atMs" in value &&
    typeof value.atMs === "number" &&
    "data" in value &&
    typeof value.data === "string"
  );
}

function loadCapture(): readonly Chunk[] {
  const fixture = new URL(
    "../fixtures/claude-2.1.310/trust-slow-boot/folder-trust-to-composer.json",
    import.meta.url,
  );
  const parsed: unknown = JSON.parse(readFileSync(fixture, "utf8"));
  if (!(Array.isArray(parsed) && parsed.every(isChunk)))
    throw new Error("the capture fixture must be an array of { atMs, data } chunks");
  return parsed;
}

const capture = loadCapture();

function chunkIndexOf(marker: string): number {
  const index = capture.findIndex((chunk) => chunk.data.includes(marker));
  if (index < 0) throw new Error(`the capture fixture has no chunk with ${JSON.stringify(marker)}`);
  return index;
}

const dialogChunkIndex = chunkIndexOf("trust");
const composerChunkIndex = chunkIndexOf("❯\u00a0");
if (capture[composerChunkIndex]!.atMs - capture[dialogChunkIndex]!.atMs <= 5_000)
  throw new Error("the capture's composer must paint more than five seconds after its dialog");
const sessions: ClaudeSessionApi[] = [];
async function open(autotrust = false) {
  const session = await startClaude({ cwd: tempDir(), autotrust });
  sessions.push(session);
  return session;
}

// Keep the fake PTY factory installed until every concurrent launch or teardown has finished.
async function waitForAll<T>(work: Promise<T>[]): Promise<T[]> {
  const outcomes = await Promise.allSettled(work);
  return outcomes.map((outcome) => {
    if (outcome.status === "rejected") throw outcome.reason;
    return outcome.value;
  });
}

afterEach(async () => {
  vi.useRealTimers();
  // A failed assertion must not leak the session or its bridge into later tests.
  try {
    await waitForAll(sessions.splice(0).map((session) => session.teardown()));
  } finally {
    resetFakes();
  }
});

/** Emit every captured chunk at its recorded offset; `beforeComposer` runs just before the
 * composer chunk, nearly nine seconds after the dialog first painted, or `slowerBy` later. */
async function replay(beforeComposer: () => void, slowerBy = 0, from = capture): Promise<void> {
  vi.useFakeTimers();
  let elapsed = 0;
  for (const chunk of from) {
    const index = capture.indexOf(chunk);
    const atMs = chunk.atMs + (index >= composerChunkIndex ? slowerBy : 0);
    await vi.advanceTimersByTimeAsync(atMs - elapsed);
    elapsed = atMs;
    if (index === composerChunkIndex) beforeComposer();
    ptys[0]!.emitData(chunk.data);
  }
  await vi.advanceTimersByTimeAsync(2_000);
}

test("C-ATTN-03 a real 2.1.310 boot that outlasts the trust budget after the answer never blocks", async () => {
  installFakes();
  const live = await open(true);
  const statuses: ElwoodSessionStatus[] = [];
  const attention: string[] = [];
  live.on("status", (event) => statuses.push(event.status));
  live.on("activity", (event) => {
    if (event.kind === "attention") attention.push(event.label);
  });
  const queued = live.sendMessage("hello");
  const pty = ptys[0]!;
  await replay(() => {
    // Answered, still held, never reported blocked.
    expect(pty.writes.some((input) => input.includes("\r"))).toBe(true);
    expect(pty.writes.join("")).not.toContain("hello");
    expect(statuses).not.toContain("blocked");
  });
  await queued;
  expect(pty.writes).toContain("\u001b[200~hello\u001b[201~");
  expect(statuses).not.toContain("blocked");
  expect(attention).toEqual([]);
});

test("C-E2E-09 C-CLAUDE-10 concurrent launches select the recorded affirmative and report only on their own composer", async () => {
  installFakes();
  const launches = await waitForAll([open(true), open(true)]);
  const observed = launches.map((live) => {
    const pty = ptys.find((candidate) => candidate.options.cwd === live.cwd);
    if (!pty) throw new Error("No fake PTY for this launch folder");
    const statuses: ElwoodSessionStatus[] = [];
    const reports: string[] = [];
    const attention: string[] = [];
    live.on("status", ({ status }) => statuses.push(status));
    live.on("activity", (event) => {
      if (event.kind === "startup_prompt") reports.push(`${event.label}: ${event.text}`);
      if (event.kind === "attention") attention.push(event.label);
    });
    return { pty, statuses, reports, attention, live };
  });
  vi.useFakeTimers();
  let elapsed = 0;
  const confirm = "\u001b[H\u001b[B\r";
  for (const chunk of capture.slice(0, composerChunkIndex)) {
    await vi.advanceTimersByTimeAsync(chunk.atMs - elapsed);
    elapsed = chunk.atMs;
    for (const { pty } of observed) pty.emitData(chunk.data);
  }
  const composerAt = capture[composerChunkIndex]!.atMs;
  await vi.advanceTimersByTimeAsync(composerAt - elapsed);
  for (const { pty, live, reports } of observed) {
    // Claude resets its caret to No between the navigation and the absolute confirmation.
    expect(pty.writes).toContain(confirm);
    expect(live.status).not.toBe("ready");
    expect(reports).toEqual([]);
  }
  // Stagger the two recorded composer tails so a report leaking across sessions is visible.
  for (const [index, { pty, live }] of observed.entries()) {
    let last = composerAt;
    for (const chunk of capture.slice(composerChunkIndex)) {
      await vi.advanceTimersByTimeAsync(chunk.atMs - last);
      pty.emitData(chunk.data);
      last = chunk.atMs;
    }
    await vi.advanceTimersByTimeAsync(2_000);
    expect(live.status).toBe("ready");
    if (index === 0) {
      expect(observed[1]!.live.status).not.toBe("ready");
      expect(observed[1]!.reports).toEqual([]);
    }
  }
  for (const { pty, live, reports, statuses, attention } of observed) {
    expect(folderTrustScreenVisible(live.terminal.snapshot().text)).toBe(false);
    const keys = pty.writes.filter((key) => !isTerminalProtocolReply(key));
    expect(keys.filter((key) => key !== "\u001b[H\u001b[B" && key !== confirm)).toEqual([]);
    expect(statuses).not.toContain("blocked");
    expect(statuses).not.toContain("exited");
    expect(attention.filter((label) => label !== "workspace_trust")).toEqual([]);
    expect(reports).toEqual([
      "workspace_trust: Detected claude workspace_trust prompt; sent home+down+enter.",
    ]);
  }
});

test("C-ATTN-11 the boot alone, slowed until only its banner shows at the readiness deadline, never blocks", async () => {
  installFakes();
  const live = await open();
  const statuses: ElwoodSessionStatus[] = [];
  const reports: string[] = [];
  live.on("status", (event) => statuses.push(event.status));
  live.on("activity", (event) => {
    if (event.kind === "attention" || event.kind === "unrecognized_startup")
      reports.push(event.label);
  });
  const queued = live.sendMessage("hello");
  // A trusted folder: the same launch without the trust dialog and its erase. The banner
  // paints 5 s after the first frame and the composer 13 s, 3 s past the readiness deadline.
  const erase = chunkIndexOf("\u001b[2K");
  const boot = capture.filter((_, index) => index < dialogChunkIndex || index > erase);
  await replay(() => expect(statuses).not.toContain("blocked"), 4_000, boot);
  await queued;
  expect(statuses).not.toContain("blocked");
  expect(reports).toEqual([]);
});

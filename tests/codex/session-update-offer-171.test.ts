/**
 * Native Codex update replays hold input through the repaint after a skip (C-API-28, C-CODEX-27).
 * Standalone 0.172.0 repaints its boot composer on start and its resume placeholder on resume.
 * No npm 0.171.0 start was captured after a skip, so that case reuses the native resume repaint.
 */

import { afterEach, expect, test, vi } from "vitest";
import { firstKeyDelayMs } from "../../src/codex/update-prompt.ts";
import { unsafeWriteRetryMs } from "../../src/core/input/constants.ts";
import { pasteSettleDelayMs } from "../../src/core/input/index.ts";
import {
  type CodexSessionApi,
  type ElwoodActivityEvent,
  type ElwoodActivityKind,
  resumeCodex,
  startCodex,
} from "../../src/index.ts";
import { codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { becomeReady, type FakePty, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(resetFakes);

/** Each capture fills all 30 rows; a final newline would scroll the composer off its row. */
const frame = (capture: string) => capturedFrame(capture).trimEnd();
/** The size the captures were taken at, so the configured composer reads as Codex drew it. */
const initialSize = { cols: 100, rows: 30 };

const v171 = "codex-0.171.0/update";
const v172 = "codex-0.172.0/update";
const offer172 = `${v172}/offer-standalone-100x30`;
/** What Codex drew after the skip, in order, and then its configured composer. */
const repaintsAfterSkip = {
  "0.171 start": [[`${v171}/resume-placeholder`], `${v171}/resume-skipped-composer`],
  "0.171 resume": [[`${v171}/resume-placeholder`], `${v171}/resume-skipped-composer`],
  "0.172 start": [
    [`${v172}/start-boot-partial`, `${v172}/start-boot-composer`, `${v172}/start-notice-partial`],
    `${v172}/start-skipped-composer`,
  ],
  "0.172 resume": [
    [`${v172}/resume-placeholder`, `${v172}/resume-notice-partial`],
    `${v172}/resume-skipped-composer`,
  ],
} as const;

async function open(launch: "start" | "resume", size = initialSize) {
  const cwd = tempDir();
  installFakes();
  let session = await startCodex({ cwd, initialSize: size });
  if (launch === "resume") {
    await becomeReady(session.elwoodSessionId, cwd);
    await session.stop();
    session = await resumeCodex({
      cwd,
      initialSize: size,
      elwoodSessionId: session.elwoodSessionId,
    });
  }
  const activity: Pick<ElwoodActivityEvent, "kind" | "label">[] = [];
  session.on("activity", (event) => {
    activity.push({ kind: event.kind, label: event.label });
  });
  vi.useFakeTimers();
  return { session, pty: ptys.at(-1)!, activity };
}

/** Let the terminal finish the replayed frame and input observe the result. */
async function paint(pty: FakePty, frame: string): Promise<void> {
  pty.emitData(`\u001b[2J\u001b[H${frame}`);
  await vi.advanceTimersByTimeAsync(unsafeWriteRetryMs * 2);
}

/** Codex hides the cursor on the offer and shows it again in its composer. */
async function showOffer(pty: FakePty, capture: string): Promise<void> {
  await paint(pty, `${tty(capturedFrame(capture))}\u001b[?25l`);
  await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
}

/** Replays the skip and returns writes from before the configured composer. */
async function writesBeforeConfiguredComposer(pty: FakePty, key: keyof typeof repaintsAfterSkip) {
  const [screens, configured] = repaintsAfterSkip[key];
  for (const screen of screens) await paint(pty, codexTty(frame(screen)));
  const beforeComposer = [...pty.writes];
  await paint(pty, codexTty(frame(configured)));
  await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
  return beforeComposer;
}

function announced(activity: readonly Pick<ElwoodActivityEvent, "kind" | "label">[]) {
  const labels = (kind: ElwoodActivityKind) =>
    activity.filter((event) => event.kind === kind).map((event) => event.label);
  return { attention: labels("attention"), startup_prompt: labels("startup_prompt") };
}

const oneSkip = { attention: ["codex-update-prompt"], startup_prompt: ["update"] };

test.each([
  ["start", `${v171}/offer-npm`, "0.171 start"],
  ["resume", `${v171}/offer-npm`, "0.171 resume"],
  ["start", offer172, "0.172 start"],
  ["resume", offer172, "0.172 resume"],
] as const)("C-CODEX-27 a %s skips the %s offer before queued input", async (launch, capture, key) => {
  const { session, pty, activity } = await open(launch);
  try {
    const sent = session.sendMessage("queued at launch");
    sent.catch(() => {});
    await showOffer(pty, capture);
    expect(pty.writes).toEqual(["2"]);
    expect(await writesBeforeConfiguredComposer(pty, key)).toEqual(["2"]);
    expect(pty.writes).toEqual(["2", "\u001b[200~queued at launch\u001b[201~", "\r"]);
    await sent;
    expect(announced(activity)).toEqual(oneSkip);
  } finally {
    vi.useRealTimers();
    await session.stop();
  }
});

test.each([
  ["sendPrompt", (session: CodexSessionApi) => session.sendPrompt("sent at launch"), "sent"],
  ["listModels", (session: CodexSessionApi) => session.listModels({ timeoutMs: 30_000 }), "/model"],
  [
    "setModel",
    (session: CodexSessionApi) => session.setModel("gpt-5.4", { timeoutMs: 30_000 }),
    "/model",
  ],
] as const)("C-API-28 a start holds %s through the offer and Codex's repaint", async (_, run, typed) => {
  const { session, pty, activity } = await open("start");
  try {
    const writing = run(session);
    writing.catch(() => {});
    await showOffer(pty, offer172);
    expect(pty.writes).toEqual(["2"]);
    expect(await writesBeforeConfiguredComposer(pty, "0.172 start")).toEqual(["2"]);
    expect(pty.writes.slice(1).join("")).toContain(typed);
    expect(pty.writes[0]).toBe("2");
    expect(announced(activity)).toEqual(oneSkip);
  } finally {
    vi.useRealTimers();
    await session.stop();
  }
});

test.each([
  "start",
  "resume",
] as const)("C-CODEX-27 a %s skips once while the offer stays on Elwood's screen after the key", async (launch) => {
  const { session, pty, activity } = await open(launch);
  try {
    const sent = session.sendMessage("queued at launch");
    sent.catch(() => {});
    await showOffer(pty, offer172);
    expect(pty.writes).toEqual(["2"]);
    // Codex took the key at once; its output reaches Elwood a second later.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pty.writes).toEqual(["2"]);
    expect(await writesBeforeConfiguredComposer(pty, `0.172 ${launch}`)).toEqual(["2"]);
    expect(pty.writes).toEqual(["2", "\u001b[200~queued at launch\u001b[201~", "\r"]);
    await sent;
    expect(announced(activity)).toEqual(oneSkip);
  } finally {
    vi.useRealTimers();
    await session.stop();
  }
});

test.each([
  [`${v171}/offer-npm-60x30`, 60],
  [`${v172}/offer-standalone-60x30`, 60],
  [`${v172}/offer-standalone-40x30`, 40],
] as const)("C-CODEX-27 a start at narrow width skips the %s offer once", async (capture, cols) => {
  const { session, pty } = await open("start", { cols, rows: 30 });
  try {
    const sent = session.sendMessage("queued at launch");
    sent.catch(() => {});
    await showOffer(pty, capture);
    expect(pty.writes).toEqual(["2"]);
    // Four retry intervals after the key, with the offer still on Elwood's screen.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pty.writes).toEqual(["2"]);
  } finally {
    vi.useRealTimers();
    await session.stop();
  }
});

test("C-CODEX-12 a resize after the key, before Codex's next screen reaches Elwood, types no second key", async () => {
  const { session, pty } = await open("start");
  try {
    await showOffer(pty, offer172);
    expect(pty.writes).toEqual(["2"]);
    // Elwood's frame changes, but Codex has drawn nothing since the key.
    await session.resize({ cols: 100, rows: 32 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pty.writes).toEqual(["2"]);
  } finally {
    vi.useRealTimers();
    await session.stop();
  }
});

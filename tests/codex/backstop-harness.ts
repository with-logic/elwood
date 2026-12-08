/**
 * A fake-PTY Codex session for the readiness backstop's tests, with a 20-second backstop unless
 * a test sets one, and the screens they paint (PRD §5.3, §5.4, C-API-76, C-ATTN-11).
 */
import { afterEach, vi } from "vitest";
import {
  type CodexSessionApi,
  type ElwoodActivityEvent,
  type ElwoodSessionStatus,
  type ElwoodWarningEvent,
  type StartCodexOptions,
  startCodex,
} from "../../src/index.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const sessions: CodexSessionApi[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

/** Codex 0.164's boot composer: Codex's own startup screen, which a late trust gate can follow. */
export const boot = capturedFrame("codex-0.164.0/boot/boot-composer").trimEnd();
/** Codex 0.171.0's sign-in screen: on the startup refusal list. */
export const signIn = capturedFrame("codex-0.171.0/startup/sign-in").trimEnd();
/** Codex 0.164.0's Folder access prompt: a recognized dialog. */
export const folderAccess = capturedFrame("codex-0.164.0/trust/folder-access").trimEnd();
/** A screen a future Codex might draw, which no rule recognizes. */
export const unknown = "Welcome to a Codex Elwood has never seen\n\n› Ask anything";
export const paste = (text: string) => `\u001b[200~${text}\u001b[201~`;

export async function start(options: Partial<StartCodexOptions> = {}) {
  installFakes();
  const session = await startCodex({ cwd: tempDir(), readinessBackstopMs: 20_000, ...options });
  sessions.push(session);
  const statuses: ElwoodSessionStatus[] = [];
  const activities: ElwoodActivityEvent[] = [];
  const warnings: ElwoodWarningEvent[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  session.on("activity", (event) => activities.push(event));
  session.on("warning", (event) => warnings.push(event));
  // The startup warning gate opens on a real timer before this test takes over the clock.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  const draw = async (output: string, startupFile = false) => {
    if (startupFile) ptys[0]!.emitStartupFileOutput(output);
    else ptys[0]!.emitData(output);
    const settled = session.terminal.settled();
    await vi.advanceTimersByTimeAsync(0);
    await settled;
  };
  const paint = (frame: string) => draw(`\u001b[2J\u001b[H${frame}`);
  /** A login shell's startup file prints `prompt` and reads the answer, before the handoff. */
  const paintStartupFile = (prompt: string) => draw(prompt, true);
  /** Attention labels and screen reports, in order. */
  const reports = () =>
    activities.flatMap((event) =>
      event.kind === "attention" || event.kind === "unrecognized_startup"
        ? [`${event.kind} ${event.label}`]
        : [],
    );
  const writes = () => ptys[0]!.writes;
  return { session, statuses, activities, warnings, paint, paintStartupFile, reports, writes };
}

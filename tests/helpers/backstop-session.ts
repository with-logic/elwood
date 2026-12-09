/**
 * What the readiness backstop's release tests observe of a fake-PTY Claude or Codex session:
 * its statuses, activity and warnings, the screens they paint on its PTY, and the keys it
 * writes (PRD §5.3, §5.4, C-API-76).
 */
import { vi } from "vitest";
import type {
  ElwoodActivityEvent,
  ElwoodSessionStatus,
  ElwoodWarningEvent,
} from "../../src/index.ts";
import type { FakePty } from "./fake-pty.ts";
import { paintSettled } from "./paint-settled.ts";

/** The events a release test reads, from any adapter's session. */
type ObservedSession = {
  readonly terminal: { settled(): Promise<void> };
  on(event: "status", handler: (event: { readonly status: ElwoodSessionStatus }) => void): unknown;
  on(event: "activity", handler: (event: ElwoodActivityEvent) => void): unknown;
  on(event: "warning", handler: (event: ElwoodWarningEvent) => void): unknown;
};

/** Labels of the startup screen reports in `activities`: the deadline's and the backstop's. */
export function startupScreenReports(activities: readonly ElwoodActivityEvent[]): string[] {
  return activities.flatMap((event) =>
    event.kind === "unrecognized_startup" ? [event.label] : [],
  );
}

/** Observe `session`, whose PTY is `pty`, then take over the clock. */
export async function observeBackstopSession(session: ObservedSession, pty: () => FakePty) {
  const statuses: ElwoodSessionStatus[] = [];
  const activities: ElwoodActivityEvent[] = [];
  const warnings: ElwoodWarningEvent[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  session.on("activity", (event) => activities.push(event));
  session.on("warning", (event) => warnings.push(event));
  // The startup warning gate opens on a real timer before this test takes over the clock.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  const settle = async () => {
    const settled = session.terminal.settled();
    await vi.advanceTimersByTimeAsync(0);
    await settled;
  };
  /** A whole screen the CLI paints after the handoff. */
  const paint = (frame: string) => paintSettled(pty(), session, frame);
  /** Output the CLI writes after the handoff, as it is. */
  const draw = (output: string) => {
    pty().emitData(output);
    return settle();
  };
  /** A login shell's startup file prints `prompt` and reads the answer, before the handoff. */
  const paintStartupFile = (prompt: string) => {
    pty().emitStartupFileOutput(prompt);
    return settle();
  };
  /** Attention labels and screen reports, in order. */
  const reports = () =>
    activities.flatMap((event) =>
      event.kind === "attention" || event.kind === "unrecognized_startup"
        ? [`${event.kind} ${event.label}`]
        : [],
    );
  return {
    statuses,
    activities,
    warnings,
    paint,
    draw,
    paintStartupFile,
    reports,
    writes: () => pty().writes,
  };
}

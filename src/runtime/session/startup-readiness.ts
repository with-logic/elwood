/**
 * Publish an unrecognized startup screen from the readiness deadline, and the
 * initial-readiness backstop, at the host's `readinessBackstopMs`, with its last settled
 * screen, and wire the backstop's release (PRD §5.3/§5.4, C-ATTN-06, C-ATTN-11, C-CODEX-26,
 * C-API-75, C-API-76).
 */
import type { ElwoodActivityEvent, ElwoodAgentKind } from "../../core/activity/index.ts";
import { unrecognizedStartupActivity } from "../../core/activity/startup.ts";
import { agentDisplayName } from "../../core/agent-display-name.ts";
import type { InitialReadyBackstopWarning } from "../../core/warnings/lifecycle.ts";
import {
  cachedLiveSnapshot,
  ptyColsBeforeResize,
  ptyDrawnCols,
  settledLiveSnapshot,
} from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import type { BackstopReleaseEvidence } from "../readiness/backstop-release.ts";
import { configuredUnlessHidden } from "../readiness/configured-composer-seam.ts";
import type { ReadinessGate, SettledFrame } from "../readiness/gate.ts";
import { defaultReadinessBackstopMs } from "../readiness/initial-ready.ts";
import { createReadinessGate } from "./readiness.ts";

/**
 * The adapter's screen evidence (C-ATTN-11, C-API-76). `ownStartupHold` also keeps the
 * backstop's `unrecognized_startup` activity off its screen, though the `initial_ready_backstop`
 * warning still fires there.
 */
type StartupDiagnostics = Omit<BackstopReleaseEvidence, "configured"> & {
  readonly session: { readonly agent: ElwoodAgentKind; readonly elwoodSessionId: string };
  /** The host's `readinessBackstopMs`; 60 seconds when absent (C-API-75). */
  readonly backstopMs?: number | undefined;
  readonly configured: (frame: string, cols?: number) => boolean;
  /** The adapter's own screens before its configured composer (C-ATTN-11). */
  readonly nativeStartupScreen: (frame: string, cols?: number) => boolean;
  readonly warnings: {
    emitWarnings(warnings: readonly InitialReadyBackstopWarning[]): void;
    duringDelivery?(deliver: () => void): void;
  };
  readonly events: {
    emit(name: "activity", event: ElwoodActivityEvent, observeRejections: true): void;
  };
};

/**
 * Retain the last settled startup screen until readiness, cancellation, or the backstop.
 * The backstop emits a content-free warning. When no recognized dialog, startup automation
 * or wait of the adapter's own (`ownStartupHold`) holds readiness it also emits a bounded
 * copy of the captured screen as `unrecognized_startup` activity, and from then on held input
 * goes to the first screen without a hold, never a startup-denylist screen (C-API-76). An unrecognized startup
 * screen's report is activity too, emitted while a frame is observed. The deadline re-reads the terminal, which a resize can have reflowed, and so
 * does `rereadFrame`, for an adapter whose evidence changes with time rather than a repaint.
 */
export function createStartupReadinessGate(
  onReady: () => void,
  resumed: boolean,
  {
    session: { agent, elwoodSessionId },
    backstopMs = defaultReadinessBackstopMs,
    configured,
    nativeStartupScreen,
    warnings,
    events,
    ...releaseEvidence
  }: StartupDiagnostics,
): ReadinessGate & {
  observeStartupFrame(terminal: ElwoodTerminal): TerminalSnapshot;
  rereadFrame(): void;
} {
  const duringDelivery = warnings.duringDelivery ?? ((deliver: () => void) => deliver());
  let screen = "";
  let screenCols: number | undefined;
  let capture = true;
  // Frames are watched until readiness or cancellation.
  let watching = true;
  // The live terminal and its last settled text, kept to reject a stale frame at the deadline.
  let terminal: ElwoodTerminal | undefined;
  let completedText: string | undefined;
  let previousCodexWidth: number | undefined;
  // Read when a frame is classified, which the deadline can do long after it rendered: output
  // since then, or a repaint in progress, makes the frame stale rather than completed.
  const frameCompleted = () =>
    watching &&
    terminal !== undefined &&
    completedText !== undefined &&
    settledLiveSnapshot(terminal)?.text === completedText;
  /** Settle on the terminal's current frame, or on no completed frame while it repaints. */
  const settle = (from: ElwoodTerminal): TerminalSnapshot | undefined => {
    terminal = from;
    if (agent === "codex") previousCodexWidth = ptyColsBeforeResize(from);
    const settled = watching ? settledLiveSnapshot(from) : undefined;
    completedText = settled?.text;
    if (settled && capture) {
      screen = settled.text;
      screenCols = ptyDrawnCols(from);
    }
    return settled;
  };
  // At the deadline a resize can have reflowed the screen without the CLI repainting it. Its
  // rows keep the width the CLI drew them at (C-CODEX-26). `settle` reassigns `terminal`, so
  // the observed terminal is read once.
  const deadlineFrame = (): SettledFrame | undefined => {
    const observed = terminal;
    const settled = observed && settle(observed);
    return settled && observed && { text: settled.text, cols: ptyDrawnCols(observed) };
  };
  const stopCapture = () => {
    screen = "";
    capture = false;
  };
  const stopWatching = () => {
    stopCapture();
    watching = false;
  };
  const gate = createReadinessGate(
    () => {
      onReady();
      stopWatching();
    },
    resumed,
    {
      backstopMs,
      configured: configuredUnlessHidden(configured),
      // Codex may have drawn a footer that only reached the host after the resize.
      // Its previous width is evidence for this diagnostic only.
      nativeStartupScreen: (frame, cols) =>
        nativeStartupScreen(frame, cols) ||
        (previousCodexWidth !== undefined && nativeStartupScreen(frame, previousCodexWidth)),
      completed: frameCompleted,
      ...releaseEvidence,
      // A listener that throws reaches the frame observer, which reports it (C-API-72).
      report: (text) =>
        events.emit(
          "activity",
          unrecognizedStartupActivity(agent, elwoodSessionId, text, "initial_ready_deadline"),
          true,
        ),
      onBackstop: (recognizedHold) => {
        const backstopScreen = screen;
        const ownHold = releaseEvidence.ownStartupHold?.(backstopScreen, screenCols) === true;
        stopCapture();
        duringDelivery(() => {
          try {
            if (!(recognizedHold || ownHold))
              events.emit(
                "activity",
                unrecognizedStartupActivity(agent, elwoodSessionId, backstopScreen),
                true,
              );
          } finally {
            warnings.emitWarnings([
              {
                elwoodSessionId,
                agent,
                source: "lifecycle",
                code: "initial_ready_backstop",
                severity: "warning",
                message: `No configured ${agentDisplayName(agent)} composer was recognized within ${backstopMs / 1_000} seconds of the first frame. Once Elwood sees the CLI start, held input goes to the first screen without a hold; if it never sees the CLI start, the input stays held. It never goes to a startup-denylist screen. After your last sendKeys or answerDialog, it waits one full backstop before it goes.`,
                raw: "initial_ready_backstop",
              },
            ]);
          }
        });
      },
    },
  );
  let rejudgeListener: ((current?: SettledFrame) => void) | undefined;
  const rereadFrame = () => rejudgeListener?.(deadlineFrame());
  gate.setFrameRejudgeListener(rereadFrame);
  return {
    ...gate,
    setFrameRejudgeListener: (listener) => {
      rejudgeListener = listener;
    },
    rereadFrame,
    ready: {
      ...gate.ready,
      cancel() {
        stopWatching();
        gate.ready.cancel();
      },
    },
    observeStartupFrame(rendered) {
      // A synchronized repaint can span PTY writes. Keep the previous settled text.
      return settle(rendered) ?? cachedLiveSnapshot(rendered);
    },
  };
}

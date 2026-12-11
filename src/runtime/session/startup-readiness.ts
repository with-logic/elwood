/**
 * Publish an unrecognized startup screen from the readiness deadline, and the
 * initial-readiness backstop, at the host's `readinessBackstopMs`, with its last settled
 * screen, and wire the backstop's release (PRD §5.3/§5.4, C-ATTN-06, C-ATTN-11, C-CODEX-26,
 * C-API-75, C-API-76).
 */
import type { ElwoodActivityEvent, ElwoodAgentKind } from "../../core/activity/index.ts";
import {
  redactedSignInScreenText,
  unrecognizedStartupActivity,
} from "../../core/activity/startup.ts";
import { agentDisplayName } from "../../core/agent-display-name.ts";
import { runEach } from "../../core/contained.ts";
import { screenUnrecognizedWarning } from "../../core/warnings/screen.ts";
import type { SessionWarningSink } from "../../core/warnings/session.ts";
import {
  cachedLiveSnapshot,
  ptyColsBeforeResize,
  ptyDrawnCols,
  settledLiveSnapshot,
} from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { launchCredentialTest } from "../../terminal/launch/handoff.ts";
import type { BackstopReleaseEvidence } from "../readiness/backstop-release.ts";
import { configuredUnlessHidden } from "../readiness/configured-composer-seam.ts";
import type { ReadinessGate, SettledFrame } from "../readiness/gate.ts";
import { defaultReadinessBackstopMs } from "../readiness/initial-ready.ts";
import { createInputLoopWatch } from "../readiness/input-loop.ts";
import { signInScreenUnlessHidden } from "../readiness/sign-in-screen-seam.ts";
import { createReadinessGate } from "./readiness.ts";

type StartupReadinessInputs = Omit<BackstopReleaseEvidence, "configured"> & {
  readonly session: { readonly agent: ElwoodAgentKind; readonly elwoodSessionId: string };
  /** The host's `readinessBackstopMs`; 60 seconds when absent (C-API-75). */
  readonly backstopMs?: number | undefined;
  /** A native dialog can carry rows that also look like the CLI's configured footer. */
  readonly inputLoopHold?: (frame: string, cols?: number) => boolean;
  readonly configured: (frame: string, cols?: number) => boolean;
  /** The adapter's own screens before its configured composer (C-ATTN-11). */
  readonly nativeStartupScreen: (frame: string, cols?: number) => boolean;
  /** The agent's sign-in screens: once one is shown, no report carries a screen (C-ATTN-06). */
  readonly signInScreen: (frame: string) => boolean;
  readonly warnings: SessionWarningSink & {
    duringDelivery?(deliver: () => void): void;
  };
  readonly events: {
    emit(name: "activity", event: ElwoodActivityEvent, observeRejections: true): void;
  };
};

/** Create the shared startup and resume gate. A quiet input-loop signal can mark the
 * current configured composer ready. Dialog and automation holds, missing-composer
 * diagnostics and the readiness backstop are applied to the same settled frame. */
export function createStartupReadinessGate(
  onReady: () => void,
  resumed: boolean,
  {
    session: { agent, elwoodSessionId },
    backstopMs = defaultReadinessBackstopMs,
    configured,
    inputLoopHold,
    nativeStartupScreen,
    signInScreen,
    warnings,
    events,
    ...releaseEvidence
  }: StartupReadinessInputs,
): ReadinessGate & {
  observeStartupFrame(terminal: ElwoodTerminal): TerminalSnapshot;
  rereadFrame(): void;
  sessionStarted(): void;
} {
  const duringDelivery = warnings.duringDelivery ?? ((deliver: () => void) => deliver());
  // Latched in `settle`, which every reported text passes first: a later frame, such as a resize
  // Codex did not repaint, can break the phrases while part of a key stays (C-ATTN-06).
  let signInShown = false;
  const report = (frameText: string, label?: "initial_ready_deadline") => {
    const text = signInShown ? redactedSignInScreenText : frameText;
    const credentialTest = launchCredentialTest(terminal?.xterm);
    const input = { agent, elwoodSessionId, screen: text, label, credentialTest };
    events.emit("activity", unrecognizedStartupActivity(input), true);
  };
  let screen = "";
  let screenCols: number | undefined;
  let capture = true;
  let watching = true;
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
  const settle = (from: ElwoodTerminal): TerminalSnapshot | undefined => {
    terminal = from;
    if (agent === "codex") previousCodexWidth = ptyColsBeforeResize(from);
    const settled = watching ? settledLiveSnapshot(from) : undefined;
    completedText = settled?.text;
    if (settled) signInShown ||= signInScreenUnlessHidden(signInScreen, settled.text);
    if (settled && capture) {
      screen = settled.text;
      screenCols = ptyDrawnCols(from);
    }
    return settled;
  };
  // Reflow can leave the CLI's rows drawn at the width before resize (C-CODEX-26).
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
    loop.stop();
  };
  const configuredComposer = configuredUnlessHidden(configured);
  const gate = createReadinessGate(
    () => {
      onReady();
      stopWatching();
    },
    resumed,
    {
      backstopMs,
      configured: configuredComposer,
      // Codex may have drawn a footer that only reached the host after the resize.
      // Its previous width is evidence for this diagnostic only.
      nativeStartupScreen: (frame, cols) =>
        nativeStartupScreen(frame, cols) ||
        (previousCodexWidth !== undefined && nativeStartupScreen(frame, previousCodexWidth)),
      completed: frameCompleted,
      ...releaseEvidence,
      // A listener that throws reaches the frame observer, which reports it (C-API-72).
      report: (text) =>
        duringDelivery(() =>
          runEach(
            () => report(text, "initial_ready_deadline"),
            () =>
              warnings.emitWarnings([
                screenUnrecognizedWarning(elwoodSessionId, agent, "startup_composer"),
              ]),
          ),
        ),
      onBackstop: (recognizedHold) => {
        const backstopScreen = screen;
        const ownHold = releaseEvidence.ownStartupHold?.(backstopScreen, screenCols) === true;
        stopCapture();
        duringDelivery(() => {
          try {
            if (!(recognizedHold || ownHold)) report(backstopScreen);
          } finally {
            warnings.emitWarnings([
              {
                elwoodSessionId,
                agent,
                source: "lifecycle",
                code: "initial_ready_backstop",
                severity: "warning",
                message: `No configured ${agentDisplayName(agent)} composer was recognized within ${backstopMs / 1_000} seconds of the first frame. From now on, held input goes to the first screen without a hold once visible text has followed the launch's handoff marker; a launch without the marker keeps this release off, though a configured composer or readiness hook still makes the session ready. It never goes to a startup-denylist screen. Raw input (sendKeys, terminal.sendInput or xterm.input) or an answerDialog call before the release moves it to one full backstop after the last of them.`,
                raw: "initial_ready_backstop",
              },
            ]);
          }
        });
      },
    },
  );
  let rejudgeListener: ((current?: SettledFrame) => void) | undefined;
  // Re-read the settled live frame when a quiet interval or deadline expires.
  const rereadFrame = () => rejudgeListener?.(deadlineFrame());
  const loop = createInputLoopWatch(rereadFrame);
  gate.setFrameRejudgeListener(rereadFrame);
  return {
    ...gate,
    setFrameRejudgeListener: (listener) => {
      rejudgeListener = listener;
    },
    rereadFrame,
    sessionStarted: loop.sessionStarted,
    observeReadinessFrame(facts, automation, frame, cols) {
      gate.observeReadinessFrame(facts, automation, frame, cols);
      if (!facts.composer_visible || facts.working_visible || gate.holdsReadiness()) return;
      if (loop.accepts(frame) && !inputLoopHold?.(frame, cols) && configuredComposer(frame, cols))
        gate.ready.mark();
    },
    ready: {
      ...gate.ready,
      cancel() {
        stopWatching();
        gate.ready.cancel();
      },
    },
    observeStartupFrame(rendered) {
      // A synchronized repaint can span PTY writes. Keep the previous settled text.
      loop.observe(rendered);
      return settle(rendered) ?? cachedLiveSnapshot(rendered);
    },
  };
}

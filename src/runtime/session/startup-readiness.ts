/** Startup readiness, deadline diagnostics and backstop release from settled CLI frames
 * (PRD §5.3/§5.4, C-ATTN-06, C-ATTN-11, C-ATTN-15, C-CODEX-26, C-API-75, C-API-76). */
import type { ElwoodActivityEvent, ElwoodAgentKind } from "../../core/activity/index.ts";
import {
  redactedSignInScreenText,
  unrecognizedStartupActivity,
} from "../../core/activity/startup.ts";
import { runEach } from "../../core/contained.ts";
import { initialReadyBackstopWarning } from "../../core/warnings/backstop.ts";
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
import { nativeComposerCheck } from "../readiness/input-loop-ready.ts";
import { InputTargetTimeout } from "../readiness/input-target-timeout.ts";
import type { SignInScreen } from "../readiness/sign-in-screen-seam.ts";
import { bindForcedTargetHold } from "./forced-target-hold.ts";
import { createReadinessGate } from "./readiness.ts";

type StartupReadinessInputs = Omit<BackstopReleaseEvidence, "configured"> & {
  readonly session: { readonly agent: ElwoodAgentKind; readonly elwoodSessionId: string };
  /** The host's `readinessBackstopMs`; 60 seconds when absent (C-API-75). */
  readonly backstopMs?: number | undefined;
  /** A native dialog can carry rows that also look like the CLI's configured footer. */
  readonly inputLoopHold?: (frame: string, cols?: number) => boolean;
  readonly configured: (frame: string, cols?: number) => boolean;
  /** The composer by structure alone: what the native input loop needs, not its words. */
  readonly inputLoopComposer: (frame: string, cols?: number) => boolean;
  /** The adapter's own screens before its configured composer (C-ATTN-11). */
  readonly nativeStartupScreen: (frame: string, cols?: number) => boolean;
  /** The agent's sign-in screens: once one is shown, no report carries a screen (C-ATTN-06). */
  readonly signInScreen: SignInScreen;
  readonly onSignInScreen?: () => void;
  readonly warnings: SessionWarningSink & {
    duringDelivery?(deliver: () => void): void;
  };
  readonly events: {
    emit(name: "activity", event: ElwoodActivityEvent, observeRejections: true): void;
  };
};
export function createStartupReadinessGate(
  onReady: () => void,
  resumed: boolean,
  {
    session: { agent, elwoodSessionId },
    backstopMs = defaultReadinessBackstopMs,
    configured,
    inputLoopComposer,
    inputLoopHold,
    nativeStartupScreen,
    signInScreen,
    onSignInScreen,
    warnings,
    events,
    ...releaseEvidence
  }: StartupReadinessInputs,
): ReadinessGate & {
  observeStartupFrame(terminal: ElwoodTerminal, fromPty: boolean): TerminalSnapshot;
  rereadFrame(): void;
  sessionStarted(): void;
} {
  const duringDelivery = warnings.duringDelivery ?? ((deliver: () => void) => deliver());
  const protectedScreen = bindForcedTargetHold({
    blocksForce: releaseEvidence.matchesStartupDenylist,
    redactsStartup: signInScreen,
    onStartupSignIn: onSignInScreen,
  });
  const report = (frameText: string, label?: "initial_ready_deadline") => {
    const text = protectedScreen.sawStartupSignIn() ? redactedSignInScreenText : frameText;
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
  const frameCompleted = () =>
    watching &&
    terminal !== undefined &&
    completedText !== undefined &&
    settledLiveSnapshot(terminal)?.text === completedText;
  const settle = (from: ElwoodTerminal, fromPty = false): TerminalSnapshot | undefined => {
    terminal = from;
    if (agent === "codex") previousCodexWidth = ptyColsBeforeResize(from);
    const settled = watching ? settledLiveSnapshot(from) : undefined;
    completedText = settled?.text;
    // A later PTY batch can cover the protected screen before the terminal settles.
    protectedScreen.observe(from, fromPty ? cachedLiveSnapshot(from) : settled, fromPty, watching);
    if (settled && capture) {
      screen = settled.text;
      screenCols = ptyDrawnCols(from);
    }
    return settled;
  };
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
  const warnComposer = () =>
    warnings.emitWarnings([screenUnrecognizedWarning(elwoodSessionId, agent, "startup_composer")]);
  const configuredComposer = configuredUnlessHidden(configured);
  const targetTimeout = new InputTargetTimeout(warnComposer);
  const gate = createReadinessGate(
    () => {
      onReady();
      stopWatching();
    },
    resumed,
    {
      backstopMs,
      onTargetUnknown: (held) => targetTimeout.observe(held ? "screen" : undefined),
      watchInputTarget: targetTimeout.watch,
      configured: configuredComposer,
      // Output can reach the model at the previous width during a resize.
      nativeStartupScreen: (frame, cols) =>
        nativeStartupScreen(frame, cols) ||
        (previousCodexWidth !== undefined && nativeStartupScreen(frame, previousCodexWidth)),
      completed: frameCompleted,
      ...releaseEvidence,
      report: (text) => {
        const warning = screenUnrecognizedWarning(elwoodSessionId, agent, "startup_composer");
        const reportDeadline = () => report(text, "initial_ready_deadline");
        duringDelivery(() => runEach(reportDeadline, () => warnings.emitWarnings([warning])));
      },
      onBackstop: (recognizedHold) => {
        const backstop = initialReadyBackstopWarning(elwoodSessionId, agent, backstopMs);
        const backstopScreen = screen;
        const ownHold = releaseEvidence.ownStartupHold?.(backstopScreen, screenCols) === true;
        stopCapture();
        duringDelivery(() => {
          try {
            if (!(recognizedHold || ownHold)) report(backstopScreen);
          } finally {
            warnings.emitWarnings([backstop]);
          }
        });
      },
    },
  );
  let rejudgeListener: ((current?: SettledFrame) => void) | undefined;
  const rereadFrame = () => rejudgeListener?.(deadlineFrame());
  const loop = createInputLoopWatch(rereadFrame);
  gate.setFrameRejudgeListener(rereadFrame);
  // Only the native input loop's own mark reads the composer's shape (C-API-28).
  const native = { configured, inputLoopComposer, inputLoopHold, accepts: loop.accepts };
  const nativeComposer = configuredUnlessHidden(
    nativeComposerCheck({ ...releaseEvidence, ...native, warn: warnComposer }),
  );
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
      if (loop.accepts(frame) && !inputLoopHold?.(frame, cols) && nativeComposer(frame, cols))
        gate.ready.mark();
    },
    ready: {
      ...gate.ready,
      cancel() {
        stopWatching();
        gate.ready.cancel();
      },
    },
    observeStartupFrame(rendered, fromPty) {
      loop.observe(rendered);
      return settle(rendered, fromPty) ?? cachedLiveSnapshot(rendered);
    },
  };
}

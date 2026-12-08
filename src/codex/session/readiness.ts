/**
 * Codex's initial-readiness gate. Its deadline needs the configured composer: Codex's native
 * status footer. When the session requests an effort Codex labels (`readiness-effort.ts`),
 * the footer counts only once its label is not `default`, or once the wait for that label
 * ends: 50 seconds after launch, or at the deadline, 10 seconds after the first frame, when
 * that is later. An effort Elwood does not recognize holds no wait. It is reported once, as is
 * missing evidence at the backstop (`readinessBackstopMs` after the first frame, 60 seconds
 * by default), as a content-free warning (PRD §5.3, §5.7, C-API-28, C-API-75).
 * Its header drawn alone, its boot composer, its resume placeholder and its footer before it
 * shows the requested effort are startup screens Codex draws before that composer, not
 * unrecognized ones (§5.4, C-ATTN-11). A backstop shorter than the wait for the label can
 * fall on that footer: it still warns, but reports no `unrecognized_startup` activity and
 * releases no held input onto it, nor onto Codex's header, resume placeholder, boot composer
 * before the default backstop, or startup refusal list (C-API-76).
 */
import { runContained } from "../../core/contained.ts";
import type { CodexReasoningEffort } from "../../core/reasoning-effort.ts";
import { defaultWaitTimeoutMs } from "../../core/session-wait.ts";
import { deadlineClock } from "../../core/timers.ts";
import type { InitialReadinessWarning } from "../../core/warnings/lifecycle.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import { createNativeBootFrameMatcher } from "../../runtime/readiness/boot-frame.ts";
import { configuredUnlessHidden } from "../../runtime/readiness/configured-composer-seam.ts";
import { initialDeadlineMs } from "../../runtime/readiness/initial-ready.ts";
import { createStartupReadinessGate } from "../../runtime/session/startup-readiness.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { CodexLaunch } from "../pty.ts";
import { codexReadinessEvidence } from "../screen/clearance.ts";
import { codexFooterShowsEffort } from "../screen/footer.ts";
import { codexUnconfiguredComposerVisible } from "../update/repaint.ts";
import { type CodexEffortLaunch, createRequestedEffortReader } from "./readiness-effort.ts";
import { codexRefusedStartupScreen } from "./startup-refusal.ts";
import type { CodexEventMap, StartCodexOptions } from "./types.ts";

/** Codex's header drawn alone while it loads (C-ATTN-11). */
export const isCodexBootFrame = createNativeBootFrameMatcher(/>_ OpenAI Codex \(v\d+\.\d+\.\d+/);
/** Codex's resume placeholder, drawn before the resumed session takes input. */
const resumeLoading = /^\s*Resuming session…/m;

/**
 * The launch facts the gate reads: a resume, the session id, the options that set an effort,
 * and the host's `readinessBackstopMs`.
 */
export type CodexReadinessLaunch = CodexEffortLaunch & {
  readonly options: Pick<StartCodexOptions, "readinessBackstopMs">;
};

/** Room left for a render still in flight before a default host wait can expire. */
const hostWaitHeadroomMs = 10_000;

/**
 * How long after launch the wait for a requested effort's label lasts. A host can wait on a
 * session only once it exists, after launch, so a ready released then comes at least
 * `hostWaitHeadroomMs` before its default `waitForStatus` timeout can end. Readiness also
 * needs the deadline, `initialDeadlineMs` after the first frame, so that holds when Codex
 * drew its first frame within 40 seconds of launch (C-API-28).
 */
const codexEffortWaitFromLaunchMs = defaultWaitTimeoutMs - hostWaitHeadroomMs;

/** What the check reports as the wait for the effort's label ends. */
export type CodexEffortWaitEvents = {
  /** The wait ended: re-judge the current frame, since an idle Codex does not repaint. */
  readonly onWaitEnded: () => void;
  /** A `default` footer counted once the wait ended: the effort was never confirmed. */
  readonly onUnconfirmed: () => void;
};

/**
 * The configured-composer check for a session that requests `effort()`, which it reads on the
 * first frame it judges or arms on, and not before. Make it at launch: the
 * wait's bound counts from this call, on the monotonic clock. Once a footer shows the effort,
 * Codex has applied its configuration: a later label, such as a pre-ready `setModel` to an
 * effort labelled `default`, cannot revoke that. The wait for the label ends
 * `codexEffortWaitFromLaunchMs` after launch, but never before the deadline, so a footer that
 * never shows it degrades to the footer alone and never holds readiness for good, and the
 * write hold and readiness release on it together.
 */
export function codexConfiguredCheck(
  effort: () => CodexReasoningEffort | undefined,
  { onWaitEnded, onUnconfirmed }: CodexEffortWaitEvents,
) {
  const launchedAtMs = deadlineClock.now();
  let effortDeadlineAtMs: number | undefined;
  let lapse: ReturnType<typeof setTimeout> | undefined;
  let lapsed = false;
  let stopped = false;
  let waitOver = false;
  return {
    /**
     * Start the wait's bound with the shared deadline, on the first rendered frame, so only a
     * session that drew one holds the timer. It falls `codexEffortWaitFromLaunchMs` after
     * launch, or with the deadline when that frame comes more than 40 seconds after launch.
     */
    arm: () => {
      if (stopped) return;
      const now = deadlineClock.now();
      effortDeadlineAtMs ??= Math.max(
        now + initialDeadlineMs,
        launchedAtMs + codexEffortWaitFromLaunchMs,
      );
      // Without an effort Codex labels, the footer counts as soon as it is drawn.
      if (!codexFooterShowsEffort(effort())) return;
      lapse ??= setTimeout(
        () => {
          lapsed = true;
          runContained(onWaitEnded);
        },
        Math.max(0, effortDeadlineAtMs - now),
      );
    },
    stop: () => {
      stopped = true;
      clearTimeout(lapse);
    },
    configured: (frame: string, cols?: number): boolean => {
      const painted = codexReadinessEvidence(frame, cols);
      if (waitOver || !painted) return painted;
      const requested = effort();
      if (codexReadinessEvidence(frame, cols, requested)) {
        waitOver = codexFooterShowsEffort(requested);
        return true;
      }
      if (!lapsed) return false;
      waitOver = true;
      runContained(onUnconfirmed);
      return true;
    },
  };
}

/**
 * `codexHome` reads the `CODEX_HOME` the launch shell reported, for the config files a fresh
 * start's effort can come from; undefined while the report is incomplete.
 */
export function createCodexReadinessGate(
  onReady: () => void,
  launch: CodexReadinessLaunch,
  warnings: { emitWarnings(warnings: readonly InitialReadinessWarning[]): void },
  events: Pick<TypedEmitter<CodexEventMap>, "emit">,
  { reportedCodexHome, startupProfile }: Pick<CodexLaunch, "reportedCodexHome" | "startupProfile">,
) {
  const { resumed, record } = launch;
  const { elwoodSessionId } = record;
  const requested = createRequestedEffortReader(launch, reportedCodexHome, (warning) =>
    warnings.emitWarnings([warning]),
  );
  const check = codexConfiguredCheck(requested.effort, {
    onUnconfirmed: () =>
      warnings.emitWarnings([requested.unconfirmedWarning(codexEffortWaitFromLaunchMs)]),
    onWaitEnded: () => gate.rereadFrame(),
  });
  // A test can hide Codex's footer everywhere the gate reads it (C-E2E-42).
  const footer = configuredUnlessHidden(codexReadinessEvidence);
  const gate = createStartupReadinessGate(
    () => {
      startupProfile.end();
      onReady();
      check.stop();
    },
    resumed,
    {
      session: { agent: "codex", elwoodSessionId },
      backstopMs: launch.options.readinessBackstopMs,
      configured: check.configured,
      // A footer still waiting for the requested effort is Codex's own, not unrecognized.
      nativeStartupScreen: (frame, cols) =>
        isCodexBootFrame(frame) ||
        codexUnconfiguredComposerVisible(frame, cols) ||
        footer(frame, cols),
      refusedStartupScreen: codexRefusedStartupScreen,
      ownStartupHold: (frame, cols) =>
        footer(frame, cols) && !footer(frame, cols, requested.effort()),
      preInputScreen: (frame) => isCodexBootFrame(frame) || resumeLoading.test(frame),
      // Codex 0.164's trust gate has followed its boot composer by up to 31 s (C-API-76).
      lateGateScreen: codexUnconfiguredComposerVisible,
      warnings,
      events,
    },
  );
  const { ready } = gate;
  return {
    ...gate,
    observeStartupFrame(rendered: ElwoodTerminal, freshPaint: boolean) {
      if (freshPaint) startupProfile.observe(rendered);
      return gate.observeStartupFrame(rendered);
    },
    ready: {
      ...ready,
      armDeadline: () => {
        check.arm();
        ready.armDeadline();
      },
      cancel: () => {
        startupProfile.end();
        check.stop();
        ready.cancel();
      },
    },
  };
}

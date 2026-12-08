/**
 * Bundles a session's initial-readiness wiring so both adapters share one blocking-aware gate.
 * `ready` fires the pre-input hook/deadline readiness; a per-frame `observeReadinessFrame`
 * combines human and automation-owned input gates so readiness never drains the queue INTO a
 * dialog (even one shown during `starting`, which never latched `blocked`) and is never starved
 * BY it — it reconciles once the dialog clears to a positive idle composer — and marks
 * resume-composer readiness. Before the first readiness it also holds physical writes until a
 * configured composer is seen; the first readiness, from a hook or otherwise, ends that hold
 * too, as does the backstop's release onto the first screen without a recognized hold. No
 * readiness source judges a frame that received PTY output can still replace (`render-wait.ts`).
 * From the deadline until that readiness it classifies unrecognized startup screens (§5.4,
 * C-ATTN-11). Implements PRD §5.3 (C-API-28, C-API-75, C-API-76).
 */

import { runContained } from "../../core/contained.ts";
import {
  type BackstopRelease,
  type BackstopReleaseEvidence,
  createBackstopRelease,
} from "../readiness/backstop-release.ts";
import type { ComposerReadyFacts } from "../readiness/initial-ready.ts";
import {
  defaultReadinessBackstopMs,
  type InputTargetEvidence,
  initialReady,
  markReadyOnResumeComposer,
} from "../readiness/initial-ready.ts";
import {
  createUnrecognizedStartupWatch,
  noUnrecognizedStartup,
  type StartupScreenEvidence,
  type UnrecognizedStartupWatch,
} from "../readiness/unrecognized-startup.ts";
import type { ReadinessGate, SettledFrame } from "./readiness-types.ts";
import { createDeferredBackstop, createRenderWait, type DeferredBackstop } from "./render-wait.ts";

export type { InitialReadinessHold, ReadinessGate, SettledFrame } from "./readiness-types.ts";

/**
 * An adapter's `composer.configured`, when supplied, is its readiness evidence for a rendered
 * composer: for Codex, its status footer, with the requested effort's label once Codex applied
 * one (§5.3). The initial deadline then marks only onto such a frame, and the resume composer
 * marks on nothing else: without it, a resume waits for a hook or the deadline, and every write
 * before readiness waits for a hook (C-API-28). The latest frame is checked only when readiness
 * or a held write asks, once the PTY output received so far has rendered: until then it can
 * still be replaced. `composer.backstopMs` defaults to 60 seconds (C-API-75); `onBackstop`
 * learns whether a recognized dialog or startup automation holds readiness then. From then on
 * the first frame without a recognized hold is the input target too (C-API-76).
 */
export function createReadinessGate(
  onReady: () => void,
  resumed: boolean,
  composer?: StartupScreenEvidence &
    BackstopReleaseEvidence & {
      readonly backstopMs?: number;
      readonly onBackstop: (recognizedHold: boolean) => void;
    },
): ReadinessGate {
  let readinessHeld = false;
  let backstopHold: (() => boolean) | undefined;
  let backstop: DeferredBackstop | undefined;
  // A failed render draws no frame, so its last frame stands in: a deferred mark retries,
  // and a deferred backstop judges. This runs in a microtask, so nothing may escape it; a
  // throwing ready listener leaves, as at the deadline, a later hook or timer to retry.
  const render = createRenderWait(() => {
    runContained(() => ready.retryWhenReleased(readinessHeld));
    backstop?.settle();
  });
  let latest: { facts: ComposerReadyFacts; frame: string; cols: number | undefined } | undefined;
  const observeFrameHold = (
    facts: ComposerReadyFacts,
    automationInputBlocking: boolean,
    frame: string,
    cols?: number,
  ) => {
    // A dialog's deferred mark waits for idle; ordinary cold-start work still
    // retains the existing hook/deadline path instead of waiting on itself.
    readinessHeld =
      facts.blocking_prompt_visible ||
      automationInputBlocking ||
      (readinessHeld && (facts.working_visible === true || !facts.composer_visible));
    latest = { facts, frame, cols };
  };
  // `mark()` is idempotent; this only stops the configured-composer check on every frame
  // after readiness. It latches after `onReady`, so a throwing listener retries (C-API-28).
  let readyFired = false;
  // Claude verifies an idle composer. Codex can verify its configured composer
  // during background work such as an MCP server retry.
  let evidence: InputTargetEvidence | undefined;
  let watch: UnrecognizedStartupWatch | undefined;
  let deadlineListener: ((current?: SettledFrame) => void) | undefined;
  // Without adapter evidence nothing is released at the backstop.
  let release: BackstopRelease | undefined;
  // An idle CLI does not repaint, so its current frame is judged for the release. The judge can
  // run inside a frame's own observation, so the re-read waits for it to end; a throwing
  // listener cannot escape the microtask, as at the deadline.
  const rejudge = () => queueMicrotask(() => runContained(() => deadlineListener?.()));
  if (composer) {
    const startup = createUnrecognizedStartupWatch(composer);
    watch = startup;
    const backstopRelease = createBackstopRelease(composer, {
      backstopMs: composer.backstopMs ?? defaultReadinessBackstopMs,
      lateGateMs: defaultReadinessBackstopMs,
      onRejudge: rejudge,
    });
    release = backstopRelease;
    // The input target: the configured composer, or from the release a frame with no hold.
    const inputTargetShown = () =>
      !render.rendering() &&
      latest !== undefined &&
      !latest.facts.blocking_prompt_visible &&
      (backstopRelease.released()
        ? !backstopRelease.holdsInput()
        : latest.facts.composer_visible && composer.configured(latest.frame, latest.cols));
    backstop = createDeferredBackstop(render, () => {
      // During an open synchronized update no composer is shown, so it reports.
      if (readyFired || inputTargetShown()) return;
      backstopHold = () => !inputTargetShown();
      backstopRelease.arm();
      try {
        // An unrecognized startup screen's block holds readiness, but it is no recognized
        // dialog, including on a blank, incomplete or native startup frame inside it.
        composer.onBackstop(readinessHeld && !startup.blocking());
      } finally {
        rejudge();
      }
    });
    evidence = {
      shown: inputTargetShown,
      ...(composer.backstopMs === undefined ? {} : { backstopMs: composer.backstopMs }),
      // The late gate counts from the timer, not from a judge a render deferred.
      onBackstop: () => {
        backstopRelease.fell();
        backstop?.fall();
      },
      onDeadline: () => {
        startup.deadlinePassed();
        deadlineListener?.();
      },
    };
  }
  const inputTarget = evidence?.shown ?? (() => false);
  const ready = initialReady(
    () => {
      backstopHold = undefined;
      watch?.end();
      onReady();
      readyFired = true;
    },
    undefined,
    // A mark waits for received PTY output to render, so the frame replacing the last one
    // is classified first; that frame retries it (C-API-28).
    () => readinessHeld || render.rendering(),
    evidence,
  );
  let inputTargetSeen = false;
  const sawInputTarget = () => {
    if (!inputTargetSeen) inputTargetSeen = inputTarget();
    return inputTargetSeen;
  };
  return {
    ready: {
      ...ready,
      cancel: () => {
        backstop?.cancel();
        release?.cancel();
        ready.cancel();
      },
    },
    bindTerminal: render.bind,
    holdsReadiness: () => readinessHeld || backstopHold?.() === true,
    holdsWrites: (everReady) =>
      (!everReady && (readinessHeld || !sawInputTarget())) || release?.holdsInput() === true,
    // The session asks only before its first readiness.
    statusCause: (kind) => release?.statusCause(kind),
    observeFrameHold,
    callerInput: () => release?.callerInput(),
    releaseAtBackstop: (facts, automationInputBlocking, frame) => {
      // After a readiness the release did not bring, no frame takes it.
      if (render.rendering() || (readyFired && release?.released() !== true)) return false;
      if (release?.judge(facts, automationInputBlocking, frame) !== true) return false;
      // The released frame ends an unrecognized startup screen's block (C-API-76).
      watch?.end();
      return true;
    },
    blockedAfterRelease: () => release?.blocked() === true,
    observeReadinessFrame: (facts, automationInputBlocking, frame, cols) => {
      observeFrameHold(facts, automationInputBlocking, frame, cols);
      if (!readyFired) markReadyOnResumeComposer(ready, resumed, facts, inputTarget, readinessHeld);
      ready.retryWhenReleased(readinessHeld);
      backstop?.settle();
    },
    unrecognizedStartup: watch ?? noUnrecognizedStartup,
    setDeadlineListener: (listener) => {
      deadlineListener = listener;
    },
  };
}

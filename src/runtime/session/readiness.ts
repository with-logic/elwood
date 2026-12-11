/**
 * Bundles a session's initial-readiness wiring so both adapters share one blocking-aware gate.
 * `ready` fires the pre-input hook/deadline readiness; a per-frame `observeReadinessFrame`
 * combines human and automation-owned input gates so readiness never drains the queue INTO a
 * dialog (even one shown during `starting`, which never latched `blocked`) or a screen on the
 * adapter's startup denylist (C-ATTN-14), and is never starved BY it — it reconciles once the
 * dialog clears to a positive idle composer, or once a configured composer follows a listed
 * screen Elwood does not recognize as a dialog — and marks resume-composer readiness. Before the
 * first readiness it also holds physical writes until a configured composer is seen; the first
 * readiness, from a hook or otherwise, ends that hold too. Backstop recovery needs a
 * verified configured composer. No readiness source judges a frame that received PTY output
 * can still replace (`render-wait.ts`). From the deadline until that readiness it classifies
 * unrecognized startup screens (§5.4, C-ATTN-11). PRD §5.3, C-API-28, C-API-75, C-API-76.
 */

import { runContained } from "../../core/contained.ts";
import {
  type BackstopRelease,
  type BackstopReleaseEvidence,
  createBackstopRelease,
} from "../readiness/backstop-release.ts";
import { createFrameHold, noStartupDenylist } from "../readiness/frame-hold.ts";
import type { ReadinessGate, SettledFrame } from "../readiness/gate.ts";
import {
  defaultReadinessBackstopMs,
  type InputTargetEvidence,
  initialReady,
  markReadyOnResumeInputTarget,
} from "../readiness/initial-ready.ts";
import type { WatchInputTarget } from "../readiness/input-target-timeout.ts";
import {
  createUnrecognizedStartupWatch,
  noUnrecognizedStartup,
  type StartupScreenEvidence,
  type UnrecognizedStartupWatch,
} from "../readiness/unrecognized-startup.ts";
import { createDeferredBackstop, createRenderWait, type DeferredBackstop } from "./render-wait.ts";

/**
 * `adapter`, when supplied, carries `configured`, its readiness evidence for a rendered
 * composer: for Codex, its status footer, with the requested effort's label once Codex applied
 * one (§5.3). The initial deadline then marks only onto such a frame, and the resume composer
 * marks on nothing else. Without `adapter`, a resume waits for a hook or the deadline, every
 * write before readiness waits for a hook (C-API-28), no screen holds as a startup-denylist
 * screen and nothing is released at the backstop. The latest frame is checked only when
 * readiness or a held write asks, once the PTY output received so far has rendered: until then
 * it can still be replaced. `adapter.backstopMs` defaults to 60 seconds (C-API-75); `onBackstop`
 * learns whether a recognized dialog or startup automation holds readiness then. From then on
 * a configured composer free of holds can recover readiness (C-API-76).
 */
export function createReadinessGate(
  onReady: () => void,
  resumed: boolean,
  adapter?: StartupScreenEvidence &
    BackstopReleaseEvidence & {
      readonly backstopMs?: number;
      readonly watchInputTarget?: WatchInputTarget;
      readonly onBackstop: (recognizedHold: boolean) => void;
    },
): ReadinessGate {
  const hold = createFrameHold(adapter ?? noStartupDenylist);
  const { denylist } = hold;
  let watch: UnrecognizedStartupWatch | undefined;
  let backstopHold: (() => boolean) | undefined;
  let backstop: DeferredBackstop | undefined;
  // A failed render draws no frame, so its last frame stands in: a deferred mark retries,
  // and a deferred backstop judges. This runs in a microtask, so nothing may escape it; a
  // throwing ready listener leaves, as at the deadline, a later hook or timer to retry.
  const render = createRenderWait(() => {
    runContained(() => ready.retryWhenReleased(hold.held()));
    backstop?.settle();
  });
  // `mark()` is idempotent; this only stops the resume mark and the backstop after readiness.
  // It latches after `onReady`, so a throwing listener retries (C-API-28).
  let readyFired = false;
  const observeFrameHold: ReadinessGate["observeFrameHold"] = (facts, automation, frame, cols) =>
    hold.observe(facts, automation, frame, cols, watch?.blocking() === true);
  // Claude verifies an idle composer. Codex can verify its configured composer
  // during background work such as an MCP server retry.
  let evidence: InputTargetEvidence | undefined;
  let rejudgeListener: ((current?: SettledFrame) => void) | undefined;
  let release: BackstopRelease | undefined;
  // An idle CLI does not repaint, so its current frame is judged for the release. The judge can
  // run inside a frame's own observation, so the re-read waits for it to end; a throwing
  // listener cannot escape the microtask, as at the deadline.
  const rejudge = () => queueMicrotask(() => runContained(() => rejudgeListener?.()));
  if (adapter) {
    const startup = createUnrecognizedStartupWatch(adapter);
    watch = startup;
    const backstopRelease = createBackstopRelease(
      { ...adapter, matchesStartupDenylist: denylist.matches },
      {
        backstopMs: adapter.backstopMs ?? defaultReadinessBackstopMs,
        onRejudge: rejudge,
        ...render.releaseGate,
      },
    );
    release = backstopRelease;
    // Read the configured composer only from settled terminal output.
    const inputTargetShown = () => {
      const latest = hold.latest();
      return (
        !render.rendering() &&
        latest !== undefined &&
        !latest.facts.blocking_prompt_visible &&
        latest.facts.composer_visible &&
        adapter.configured(latest.frame, latest.cols)
      );
    };
    const deferred = createDeferredBackstop(render, () => {
      // During an open synchronized update no composer is shown, so it reports.
      if (readyFired || inputTargetShown()) return;
      backstopHold = () => !inputTargetShown();
      backstopRelease.arm();
      try {
        // An unrecognized startup screen's block holds readiness, but it is no recognized
        // dialog, including on a blank, incomplete or native startup frame inside it.
        adapter.onBackstop(
          hold.blockingFromBackstop(backstopRelease.armed()) && !startup.blocking(),
        );
      } finally {
        rejudge();
      }
    });
    backstop = deferred;
    evidence = {
      shown: inputTargetShown,
      ...(adapter.backstopMs === undefined ? {} : { backstopMs: adapter.backstopMs }),
      onBackstop: deferred.fall,
      onDeadline: () => {
        startup.deadlinePassed();
        rejudgeListener?.();
      },
    };
  }
  const inputTarget = evidence?.shown ?? (() => false);
  const ready = initialReady(
    () => {
      backstopHold = undefined;
      denylist.end();
      watch?.end();
      onReady();
      readyFired = true;
      release?.readied();
    },
    undefined,
    // A mark waits for received PTY output to render, so the frame replacing the last one
    // is classified first; that frame retries it (C-API-28).
    () => hold.held() || render.rendering(),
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
    watchInputTarget: adapter?.watchInputTarget,
    holdsReadiness: () => hold.held() || backstopHold?.() === true,
    holdsWrites: (everReady) =>
      (!everReady && (hold.blocking() || !sawInputTarget())) || release?.holdsInput() === true,
    statusCause: (kind) => release?.statusCause(kind),
    releaseOwnsFrame: () => release?.ownsFrame() === true && !inputTarget(),
    observeFrameHold,
    observeAnsweredTrustHoldGone: hold.observeAnsweredTrustHoldGone,
    callerInput: () => release?.callerInput(),
    releaseAtBackstop: (facts, automationInputBlocking, frame) => {
      if (render.rendering() || release?.judge(facts, automationInputBlocking, frame) !== true)
        return false;
      // The released frame ends an unrecognized startup screen's block (C-API-76), and a listed
      // screen's hold: the release never falls on a frame that shows one.
      watch?.end();
      denylist.end();
      return true;
    },
    listedBlockAfterRelease: () => release?.blocked() === true,
    hasReleasedAtBackstop: () => release?.released() === true,
    releaseArmed: () => release?.armed() === true,
    observeReadinessFrame: (facts, automationInputBlocking, frame, cols) => {
      observeFrameHold(facts, automationInputBlocking, frame, cols);
      if (!readyFired)
        markReadyOnResumeInputTarget(ready, resumed, facts, inputTarget, hold.held());
      ready.retryWhenReleased(hold.held());
      backstop?.settle();
    },
    unrecognizedStartup: watch ?? noUnrecognizedStartup,
    setFrameRejudgeListener: (listener) => {
      rejudgeListener = listener;
    },
  };
}

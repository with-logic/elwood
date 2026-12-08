/**
 * Bundles a session's initial-readiness wiring so both adapters share one blocking-aware gate.
 * `ready` fires the pre-input hook/deadline readiness; a per-frame `observeReadinessFrame`
 * combines human and automation-owned input gates so readiness never drains the queue INTO a
 * dialog or a refused startup screen (C-ATTN-14), even one shown during `starting`, and is never
 * starved BY it: it reconciles once the screen clears to a positive idle composer. It marks
 * resume-composer readiness. Before the first readiness it holds physical writes until a
 * configured composer is seen or readiness fires. No readiness source judges a frame received
 * PTY output can still replace (`render-wait.ts`). From the deadline until readiness it classifies
 * unrecognized startup screens (§5.4, C-ATTN-11). Implements PRD §5.3 (C-API-28, C-API-75).
 */

import { runContained } from "../../core/contained.ts";
import type { ComposerReadyFacts } from "../readiness/initial-ready.ts";
import {
  type ConfiguredComposerEvidence,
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
 * learns whether a recognized dialog or startup automation holds readiness then.
 */
export function createReadinessGate(
  onReady: () => void,
  resumed: boolean,
  composer?: StartupScreenEvidence & {
    /** The adapter's startup refusal list: it holds as a recognized dialog does (C-ATTN-14). */
    readonly refusedStartupScreen: (frame: string) => boolean;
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
    // A dialog's or refused screen's deferred mark waits for idle; cold-start work alone
    // does not hold the hook/deadline path.
    readinessHeld =
      facts.blocking_prompt_visible ||
      composer?.refusedStartupScreen(frame) === true ||
      automationInputBlocking ||
      (readinessHeld && (facts.working_visible === true || !facts.composer_visible));
    latest = { facts, frame, cols };
  };
  // `mark()` is idempotent; this only stops the configured-composer check on every frame
  // after readiness. It latches after `onReady`, so a throwing listener retries (C-API-28).
  let readyFired = false;
  // Claude verifies an idle composer. Codex can verify its configured composer
  // during background work such as an MCP server retry.
  let evidence: ConfiguredComposerEvidence | undefined;
  let watch: UnrecognizedStartupWatch | undefined;
  let deadlineListener: ((current?: SettledFrame) => void) | undefined;
  if (composer) {
    const startup = createUnrecognizedStartupWatch(composer);
    watch = startup;
    const shown = () =>
      !render.rendering() &&
      latest?.facts.composer_visible === true &&
      !latest.facts.blocking_prompt_visible &&
      composer.configured(latest.frame, latest.cols);
    backstop = createDeferredBackstop(render, () => {
      // During an open synchronized update no composer is shown, so it reports.
      if (readyFired || shown()) return;
      backstopHold = () => !shown();
      // An unrecognized startup screen's block holds readiness, but it is no recognized
      // dialog, including on a blank, incomplete or native startup frame inside it.
      composer.onBackstop(readinessHeld && !startup.blocking());
    });
    evidence = {
      shown,
      ...(composer.backstopMs === undefined ? {} : { backstopMs: composer.backstopMs }),
      onBackstop: backstop.fall,
      onDeadline: () => {
        startup.deadlinePassed();
        deadlineListener?.();
      },
    };
  }
  const configured = evidence?.shown ?? (() => false);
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
  let configuredComposerSeen = false;
  const sawConfiguredComposer = () => {
    if (!configuredComposerSeen) configuredComposerSeen = configured();
    return configuredComposerSeen;
  };
  return {
    ready: {
      ...ready,
      cancel: () => {
        backstop?.cancel();
        ready.cancel();
      },
    },
    bindTerminal: render.bind,
    holdsReadiness: () => readinessHeld || backstopHold?.() === true,
    holdsWrites: () => readinessHeld || !sawConfiguredComposer(),
    observeFrameHold,
    observeReadinessFrame: (facts, automationInputBlocking, frame, cols) => {
      observeFrameHold(facts, automationInputBlocking, frame, cols);
      if (!readyFired) markReadyOnResumeComposer(ready, resumed, facts, configured, readinessHeld);
      ready.retryWhenReleased(readinessHeld);
      backstop?.settle();
    },
    unrecognizedStartup: watch ?? noUnrecognizedStartup,
    setDeadlineListener: (listener) => {
      deadlineListener = listener;
    },
  };
}

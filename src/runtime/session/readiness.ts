/**
 * Bundles a session's initial-readiness wiring so both adapters share one blocking-aware gate.
 * `ready` fires the pre-input hook/deadline readiness; a per-frame `observeReadinessFrame`
 * combines human and automation-owned input gates so readiness never drains the queue INTO a
 * dialog (even one shown during `starting`, which never latched `blocked`) or a screen on the
 * adapter's startup denylist (C-ATTN-14), and is never starved BY it — it reconciles once the
 * dialog clears to a positive idle composer, or once a configured composer follows a listed
 * screen Elwood does not recognize as a dialog — and marks resume-composer readiness. Before the
 * first readiness it also holds physical writes until a configured composer is seen; the first
 * readiness, from a hook or otherwise, ends that hold too. No readiness source judges a frame
 * that received PTY output can still replace (`render-wait.ts`). From the deadline until that
 * readiness it classifies unrecognized startup screens (§5.4, C-ATTN-11). Implements PRD §5.3
 * (C-API-28, C-API-75).
 */

import { runContained } from "../../core/contained.ts";
import type { ReadinessGate, SettledFrame } from "../readiness/gate.ts";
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
import { createDeferredBackstop, createRenderWait, type DeferredBackstop } from "./render-wait.ts";

/**
 * `adapter`, when supplied, carries `configured`, its readiness evidence for a rendered
 * composer: for Codex, its status footer, with the requested effort's label once Codex applied
 * one (§5.3). The initial deadline then marks only onto such a frame, and the resume composer
 * marks on nothing else. Without `adapter`, a resume waits for a hook or the deadline, every
 * write before readiness waits for a hook (C-API-28), and no screen holds as a startup-denylist
 * screen. The latest frame is checked only when readiness or a held write asks, once the PTY
 * output received so far has rendered: until then it can still be replaced.
 * `adapter.backstopMs` defaults to 60 seconds (C-API-75); `onBackstop` learns whether a
 * recognized dialog or startup automation holds readiness then.
 */
export function createReadinessGate(
  onReady: () => void,
  resumed: boolean,
  adapter?: StartupScreenEvidence & {
    /** The frame contains a startup-denylist phrase (C-ATTN-14), quoted in a transcript too. */
    readonly matchesStartupDenylist: (frame: string) => boolean;
    readonly backstopMs?: number;
    readonly onBackstop: (recognizedHold: boolean) => void;
  },
): ReadinessGate {
  // A recognized dialog, startup automation or an unrecognized startup screen's block (C-ATTN-11);
  // it holds writes too.
  let blockingHeld = false;
  // A listed screen Elwood does not recognize as a dialog, or answer itself, holds readiness, not
  // writes, until a configured composer follows it (C-ATTN-14); a recognized one holds as that
  // dialog or automation does. No listed screen draws a configured composer, so a transcript
  // quoting an entry above one holds nothing.
  let denylistHeld = false;
  // The frame observer reads each frame twice before readiness, so the second read reuses the
  // first match. It is this session's own, and lets go of its frame once readiness fires.
  let matched: { readonly frame: string; readonly listed: boolean } | undefined;
  const matchesDenylist = (frame: string, match: (frame: string) => boolean) => {
    if (matched?.frame !== frame) matched = { frame, listed: match(frame) };
    return matched.listed;
  };
  // `mark()` is idempotent; this only stops the per-frame startup checks after readiness. It
  // latches after `onReady`, so a throwing listener retries (C-API-28).
  let readyFired = false;
  const readinessHeld = () => blockingHeld || denylistHeld;
  let watch: UnrecognizedStartupWatch | undefined;
  let backstopHold: (() => boolean) | undefined;
  let backstop: DeferredBackstop | undefined;
  // A failed render draws no frame, so its last frame stands in: a deferred mark retries,
  // and a deferred backstop judges. This runs in a microtask, so nothing may escape it; a
  // throwing ready listener leaves, as at the deadline, a later hook or timer to retry.
  const render = createRenderWait(() => {
    runContained(() => ready.retryWhenReleased(readinessHeld()));
    backstop?.settle();
  });
  let latest: { facts: ComposerReadyFacts; frame: string; cols: number | undefined } | undefined;
  const observeFrameHold = (
    facts: ComposerReadyFacts,
    automationInputBlocking: boolean,
    frame: string,
    cols?: number,
  ) => {
    if (adapter && !readyFired) {
      // After the deadline the unrecognized-startup block reaches this frame as a blocking prompt
      // too, but it is Elwood's own hold: a recognized dialog has already ended it (C-ATTN-11).
      const recognized =
        automationInputBlocking || (facts.blocking_prompt_visible && watch?.blocking() !== true);
      const listed =
        !(denylistHeld || recognized) && matchesDenylist(frame, adapter.matchesStartupDenylist);
      denylistHeld =
        (denylistHeld || listed) && !(facts.composer_visible && adapter.configured(frame, cols));
    }
    // A dialog's deferred mark waits for idle; ordinary cold-start work still
    // retains the existing hook/deadline path instead of waiting on itself.
    blockingHeld =
      facts.blocking_prompt_visible ||
      automationInputBlocking ||
      (blockingHeld && (facts.working_visible === true || !facts.composer_visible));
    latest = { facts, frame, cols };
  };
  // Claude verifies an idle composer. Codex can verify its configured composer
  // during background work such as an MCP server retry.
  let evidence: ConfiguredComposerEvidence | undefined;
  let deadlineListener: ((current?: SettledFrame) => void) | undefined;
  if (adapter) {
    const startup = createUnrecognizedStartupWatch(adapter);
    watch = startup;
    const shown = () =>
      !render.rendering() &&
      latest?.facts.composer_visible === true &&
      !latest.facts.blocking_prompt_visible &&
      adapter.configured(latest.frame, latest.cols);
    backstop = createDeferredBackstop(render, () => {
      // During an open synchronized update no composer is shown, so it reports.
      if (readyFired || shown()) return;
      backstopHold = () => !shown();
      // An unrecognized startup screen's block holds readiness, but it is no recognized
      // dialog, including on a blank, incomplete or native startup frame inside it.
      adapter.onBackstop(blockingHeld && !startup.blocking());
    });
    evidence = {
      shown,
      ...(adapter.backstopMs === undefined ? {} : { backstopMs: adapter.backstopMs }),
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
      matched = undefined;
      watch?.end();
      onReady();
      readyFired = true;
    },
    undefined,
    // A mark waits for received PTY output to render, so the frame replacing the last one
    // is classified first; that frame retries it (C-API-28).
    () => readinessHeld() || render.rendering(),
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
    holdsReadiness: () => readinessHeld() || backstopHold?.() === true,
    holdsWrites: () => blockingHeld || !sawConfiguredComposer(),
    observeFrameHold,
    observeReadinessFrame: (facts, automationInputBlocking, frame, cols) => {
      observeFrameHold(facts, automationInputBlocking, frame, cols);
      if (!readyFired)
        markReadyOnResumeComposer(ready, resumed, facts, configured, readinessHeld());
      ready.retryWhenReleased(readinessHeld());
      backstop?.settle();
    },
    unrecognizedStartup: watch ?? noUnrecognizedStartup,
    setDeadlineListener: (listener) => {
      deadlineListener = listener;
    },
  };
}

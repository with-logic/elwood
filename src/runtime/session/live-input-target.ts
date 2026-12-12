/** Verifies the native composer by default and checks eligibility for force (C-API-76/78). */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import type { InputTargetPolicy } from "../../core/control-queue/traits.ts";
import type { WatchInputTarget } from "../../core/control-queue/types.ts";
import { throwIfInputAborted, writeWhenSafe } from "../../core/input/abort.ts";
import type { NativeComposerInput, WorkingDraft } from "../../core/input/paste-guard.ts";
import type { ScreenFactReading } from "../../core/screen-facts.ts";
import type { ElwoodWarningEvent } from "../../core/types.ts";
import {
  composerDraftPendingWarning,
  screenUnrecognizedWarning,
} from "../../core/warnings/screen.ts";
import {
  captureNativePaintGeneration,
  settledLiveSnapshot,
  settledPtySnapshot,
  subscribeRender,
} from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { type InputTargetHold, InputTargetTimeout } from "../readiness/input-target-timeout.ts";
import { bindForcedInputTarget } from "./forced-input-target.ts";

type LiveInputTargetOptions = {
  readonly terminal: ElwoodTerminal;
  readonly closing: AbortSignal;
  readonly composer: () => NativeComposerInput;
  readonly isInputBlocked: () => boolean;
  readonly hasOwnedHold: () => boolean;
  readonly hasReachedReadiness: () => boolean;
  readonly warn: (hold: InputTargetHold) => void;
};

const knownDialogFrames = new WeakMap<ElwoodTerminal["xterm"], string>();

export function bindInputTargetWarning(
  elwoodSessionId: string,
  agent: ElwoodAgentKind,
  emitWarnings: (warnings: readonly ElwoodWarningEvent[]) => void,
) {
  const screen = () => screenUnrecognizedWarning(elwoodSessionId, agent, "input_target");
  const reports = {
    screen,
    draft: agent === "codex" ? () => composerDraftPendingWarning(elwoodSessionId) : screen,
  } satisfies Record<InputTargetHold, () => ElwoodWarningEvent>;
  return (hold: InputTargetHold) => emitWarnings([reports[hold]()]);
}

/** Keep the current recognized dialog separate from the latch for partial repaints. */
export function bindFrameDialogObservation(unknownGateRule: string, genericDialogRule?: string) {
  let reportedUnknownDialog = false;
  return (
    active: { readonly terminal: ElwoodTerminal; readonly inputBlocking: boolean },
    text: string,
    rendered: ScreenFactReading & { readonly retainedTrust?: true },
  ) => {
    const { terminal } = active;
    const nativeGate = rendered.facts.blocking_prompt_visible && !rendered.retainedTrust;
    const knownGate =
      nativeGate &&
      rendered.matched.some(
        ({ id, fact }) =>
          fact === "blocking_prompt_visible" && id !== unknownGateRule && id !== genericDialogRule,
      );
    if (knownGate) knownDialogFrames.set(terminal.xterm, text);
    else knownDialogFrames.delete(terminal.xterm);
    const unknown = rendered.matched.some(({ id }) => id === unknownGateRule);
    // A retained trust hold on a blank or partial repaint cannot end the episode.
    if (unknown === reportedUnknownDialog || (active.inputBlocking && !nativeGate)) return false;
    if (settledLiveSnapshot(terminal)?.text !== text) return false;
    reportedUnknownDialog = unknown;
    return unknown;
  };
}

/**
 * `watch` bounds each send waiting on composer recognition, draft paint, or draft clearance.
 * `wait` keeps the queue slot before submission, and `blocked` rechecks each physical write.
 * A currently recognized modal or owned interaction keeps its own lifetime.
 */
export function bindLiveInputTarget({
  terminal,
  closing,
  composer,
  isInputBlocked,
  hasOwnedHold,
  hasReachedReadiness,
  warn,
}: LiveInputTargetOptions) {
  const timeout = new InputTargetTimeout(warn);
  const forceable = bindForcedInputTarget(
    terminal,
    (text) => composer().blocksForcedInput?.(text) === true,
  );
  let classified: TerminalSnapshot | undefined;
  let empty = false;
  let staged = false;
  let preparing: WorkingDraft | undefined;
  let entered: { paint: () => number | undefined; draft: WorkingDraft } | undefined;
  const classifyTarget = (frame: TerminalSnapshot | undefined) => {
    if (classified !== frame) {
      classified = frame;
      const native = composer();
      empty = frame !== undefined && Boolean(native.emptyFrame() ?? native.workingEmptyFrame?.());
      staged = frame !== undefined && !empty && native.stagedFrame();
    }
  };
  const observeMissingEvidence = (
    frame: TerminalSnapshot | undefined,
    recognized: boolean,
    draftPending: boolean,
    forceableScreen: boolean,
  ) => {
    const knownDialog = frame !== undefined && knownDialogFrames.get(terminal.xterm) === frame.text;
    const mayTimeOut = hasReachedReadiness() && !knownDialog && !hasOwnedHold();
    let hold: InputTargetHold | undefined;
    if (!recognized) hold = "screen";
    else if (draftPending) hold = "draft";
    timeout.observe(mayTimeOut ? hold : undefined, { draftPending, forceableScreen });
  };
  const update = ({ beforePaste = false, allowUnrecognizedTarget = false } = {}) => {
    const held = isInputBlocked();
    const frame = settledPtySnapshot(terminal);
    classifyTarget(frame);
    const pendingClearance = entered?.draft.consumed === false ? entered : undefined;
    const composerClear = empty && !held;
    const freshPaint = pendingClearance?.paint() !== undefined;
    if (pendingClearance && composerClear && freshPaint) pendingClearance.draft.consumed = true;
    const precedingDraft = entered?.draft.consumed === false;
    const awaitingEnter = preparing?.awaitingEnter === true ? preparing : undefined;
    const workingDraft = awaitingEnter ?? pendingClearance?.draft;
    const visibleWorkingDraft = workingDraft?.staged() === true;
    const recognized = empty || staged || visibleWorkingDraft;
    const awaitingDraft = awaitingEnter !== undefined && !visibleWorkingDraft;
    const forceableScreen = forceable(frame, recognized);
    observeMissingEvidence(frame, recognized, precedingDraft || awaitingDraft, forceableScreen);
    const missingTarget = !(recognized || (allowUnrecognizedTarget && forceableScreen));
    const priorDraftBlocksPaste = beforePaste && precedingDraft;
    return held || missingTarget || priorDraftBlocksPaste;
  };
  const blockedForPaste = () => update({ beforePaste: true });
  const forcedPromptGuard = {
    blocked: () => update({ allowUnrecognizedTarget: true }),
    blockedForPaste: () => update({ beforePaste: true, allowUnrecognizedTarget: true }),
  };
  // Retain the restriction until command text writes, even after its preflight succeeds.
  const blockedForCommand = () => entered !== undefined && (blockedForPaste() || !empty);
  const targetChecks = {
    composer: blockedForPaste,
    forced_prompt: forcedPromptGuard.blockedForPaste,
    prior_draft: blockedForCommand,
  } satisfies Record<InputTargetPolicy, () => boolean>;
  // Frame observers run after render listeners. Check after they publish modal ownership.
  const off = subscribeRender(terminal, () => {
    if (timeout.hasPendingInput())
      queueMicrotask(() => {
        if (!closing.aborted) update();
      });
  });
  closing.addEventListener("abort", off, { once: true });
  const watch: WatchInputTarget = (cancel, send, options) => {
    update();
    return timeout.watch(cancel, send, options);
  };
  return {
    // Recheck the current target and update the timeout at the physical key boundary.
    blocked: update,
    isEmpty: () => {
      classifyTarget(settledPtySnapshot(terminal));
      return empty;
    },
    blockedForPaste,
    forcedPromptGuard,
    blockedForCommand,
    beginTextWrite: () => {
      preparing = undefined;
      entered = undefined;
    },
    prepareWorkingDraft(staged: () => boolean): WorkingDraft {
      preparing = { staged, awaitingEnter: false, consumed: false };
      return preparing;
    },
    // Preserve the predecessor's draft until a native paint verifies fresh empty input.
    async forwardWorkingEnter(
      draft: WorkingDraft,
      write: () => void | Promise<void>,
    ): Promise<void> {
      const nativePaint = captureNativePaintGeneration(terminal);
      preparing = undefined;
      await write();
      entered = { paint: nativePaint, draft };
    },
    watch,
    wait: (signal: AbortSignal, policy: InputTargetPolicy) => {
      throwIfInputAborted(signal);
      const blocked = targetChecks[policy];
      return blocked() ? writeWhenSafe(terminal, { blocked }, signal, () => undefined) : undefined;
    },
  };
}

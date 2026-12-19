/** Verifies composers by default and bounds the explicit force exception (C-API-76/78). */
import type { InputTargetPolicy } from "../../core/control-queue/traits.ts";
import type { WatchInputTarget } from "../../core/control-queue/types.ts";
import { throwIfInputAborted, writeWhenSafe } from "../../core/input/abort.ts";
import type { NativeComposerInput, WorkingDraft } from "../../core/input/paste-guard.ts";
import type { ScreenFactReading } from "../../core/screen-facts.ts";
import {
  captureNativePaintGeneration,
  settledLiveSnapshot,
  settledPtySnapshot,
  subscribeRender,
} from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { type InputTargetHold, InputTargetTimeout } from "../readiness/input-target-timeout.ts";
import {
  forceInputEvidence,
  hasProtectedTargetHold,
  updateProtectedTargetHold,
} from "./forced-target-hold.ts";
import { stagedInputText } from "./session-input.ts";

export { bindInputTargetWarning } from "../readiness/input-target-timeout.ts";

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

/** Bound target waits, reserve the queue slot, and recheck each physical write. */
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
  let classified: TerminalSnapshot | undefined;
  let empty = false;
  let staged: boolean | undefined;
  let preparing: WorkingDraft | undefined;
  let entered: { paint: () => number | undefined; draft: WorkingDraft } | undefined;
  const classifyTarget = (frame: TerminalSnapshot | undefined, emptyOnly = false) => {
    if (classified !== frame) {
      classified = frame;
      const native = composer();
      empty = frame !== undefined && Boolean(native.emptyFrame() ?? native.workingEmptyFrame?.());
      staged = undefined;
    }
    if (!emptyOnly) staged ??= frame !== undefined && !empty && composer().stagedFrame();
  };
  const observeHold = (
    frame: TerminalSnapshot | undefined,
    hold: InputTargetHold | undefined,
    forcedHold: InputTargetHold | null | undefined,
  ) => {
    const knownDialog = frame !== undefined && knownDialogFrames.get(terminal.xterm) === frame.text;
    const mayTimeOut = hasReachedReadiness() && !knownDialog && !hasOwnedHold();
    timeout.observe(mayTimeOut ? hold : undefined, mayTimeOut ? forcedHold : null);
  };
  const observeDraftState = (held: boolean) => {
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
    return { recognized, precedingDraft, awaitingDraft };
  };
  const update = ({ beforePaste = false, force = false } = {}, ownedText?: string) => {
    const held = isInputBlocked();
    const frame = settledPtySnapshot(terminal);
    classifyTarget(frame);
    const { recognized: known, precedingDraft, awaitingDraft } = observeDraftState(held);
    const matches = (text?: string) =>
      known || Boolean(frame && text && composer().stagedFrameWithPayload?.(text));
    const recognized = matches(stagedInputText(terminal));
    const { protectedScreenHeld, skipUnfamiliar } = forceInputEvidence(
      terminal,
      frame,
      held,
      recognized,
    );
    const draft = precedingDraft || awaitingDraft ? "draft" : null;
    const hold = recognized ? (draft ?? undefined) : "screen";
    const forcedHold = skipUnfamiliar ? draft : hold;
    observeHold(frame, hold, protectedScreenHeld ? null : forcedHold);
    // Recovery and cleanup own a write, never the next caller's deadline.
    if (ownedText !== undefined) return held || !matches(ownedText);
    const validTarget = force ? !protectedScreenHeld && (recognized || skipUnfamiliar) : recognized;
    return held || !validTarget || (beforePaste && precedingDraft);
  };
  const blockedForPaste = () => update({ beforePaste: true });
  const forcedPromptGuard = {
    blocked: () => update({ force: true }),
    blockedForPaste: () => update({ beforePaste: true, force: true }),
  };
  // Retain the restriction until command text writes, even after its preflight succeeds.
  const blockedForCommand = () => entered !== undefined && (blockedForPaste() || !empty);
  const targetChecks = {
    composer: blockedForPaste,
    forced_prompt: forcedPromptGuard.blockedForPaste,
    prior_draft: blockedForCommand,
  } satisfies Record<InputTargetPolicy, () => boolean>;
  // The native render callback publishes modal ownership after the render listeners run.
  const off = subscribeRender(terminal, () => {
    const updatePending = timeout.hasPendingInput();
    if (!(updatePending || hasProtectedTargetHold(terminal))) return;
    queueMicrotask(() => {
      if (closing.aborted) return;
      if (updatePending) {
        update();
        return;
      }
      // Clear a retained protected-screen hold as soon as a verified composer returns.
      const frame = settledPtySnapshot(terminal);
      classifyTarget(frame);
      updateProtectedTargetHold(terminal, frame, empty || staged === true);
    });
  });
  closing.addEventListener("abort", off, { once: true });
  const watch: WatchInputTarget = (cancel, send, options) => {
    update();
    return timeout.watch(cancel, send, options);
  };
  return {
    blocked: (ownedText?: string) => update({}, ownedText),
    isEmpty: () => {
      classifyTarget(settledPtySnapshot(terminal), true);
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

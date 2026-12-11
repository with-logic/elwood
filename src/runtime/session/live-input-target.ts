/** Bounds queued input until the CLI draws a usable native composer (C-API-76). */
import type { WatchInputTarget } from "../../core/control-queue/types.ts";
import { throwIfInputAborted, writeWhenSafe } from "../../core/input/abort.ts";
import type { RecoveryComposer } from "../../core/input/paste-guard.ts";
import type { ScreenFactReading } from "../../core/screen-facts.ts";
import {
  captureNativePaintGeneration,
  settledLiveSnapshot,
  settledPtySnapshot,
  subscribeRender,
} from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { InputTargetTimeout } from "../readiness/input-target-timeout.ts";

type LiveInputTargetOptions = {
  readonly terminal: ElwoodTerminal;
  readonly closing: AbortSignal;
  readonly composer: () => RecoveryComposer;
  readonly isInputBlocked: () => boolean;
  readonly hasOwnedHold: () => boolean;
  readonly hasReachedReadiness: () => boolean;
  readonly warn: () => void;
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

/**
 * `watch` binds each send to unfamiliar-target deadlines after initial readiness.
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
  let classified: TerminalSnapshot | undefined;
  let empty = false;
  let staged = false;
  let paintAfterWorkingEnter: (() => number | undefined) | undefined;
  const classifyTarget = (frame: TerminalSnapshot | undefined) => {
    if (classified !== frame) {
      classified = frame;
      const native = composer();
      empty = frame !== undefined && Boolean(native.emptyFrame() ?? native.workingEmptyFrame?.());
      staged = frame !== undefined && !empty && native.stagedFrame();
    }
  };
  const update = (beforePaste = false) => {
    const held = isInputBlocked();
    const frame = settledPtySnapshot(terminal);
    classifyTarget(frame);
    if (!held && empty && paintAfterWorkingEnter?.() !== undefined)
      paintAfterWorkingEnter = undefined;
    const recognized = empty || staged;
    const precedingDraft = paintAfterWorkingEnter !== undefined;
    const knownDialog = frame !== undefined && knownDialogFrames.get(terminal.xterm) === frame.text;
    timeout.observe(
      hasReachedReadiness() && (!recognized || precedingDraft) && !knownDialog && !hasOwnedHold(),
    );
    return held || !recognized || (beforePaste && precedingDraft);
  };
  const blockedForPaste = () => update(true);
  // Commands keep their own target rules when no earlier guidance draft needs clearing.
  const blockedForCommand = () => paintAfterWorkingEnter !== undefined && blockedForPaste();
  // Frame observers run after render listeners. Check after they publish modal ownership.
  const off = subscribeRender(terminal, () => {
    if (timeout.hasPendingInput())
      queueMicrotask(() => {
        if (!closing.aborted) update();
      });
  });
  closing.addEventListener("abort", off, { once: true });
  const watch: WatchInputTarget = (cancel, send) => {
    update();
    return timeout.watch(cancel, send);
  };
  return {
    // Recheck the current target and update the timeout at the physical key boundary.
    blocked: update,
    blockedForPaste,
    // Preserve the predecessor's draft until a native paint verifies fresh empty input.
    async forwardWorkingEnter(write: () => void | Promise<void>): Promise<void> {
      const nativePaint = captureNativePaintGeneration(terminal);
      await write();
      paintAfterWorkingEnter = nativePaint;
    },
    watch,
    wait: (signal: AbortSignal, requiresComposer: boolean) => {
      throwIfInputAborted(signal);
      const blocked = requiresComposer ? blockedForPaste : blockedForCommand;
      return blocked() ? writeWhenSafe(terminal, { blocked }, signal, () => undefined) : undefined;
    },
  };
}

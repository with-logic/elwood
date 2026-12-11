/** Bounds queued input until the CLI draws a usable native composer (C-API-76). */
import type { WatchInputTarget } from "../../core/control-queue/types.ts";
import { throwIfInputAborted, writeWhenSafe } from "../../core/input/abort.ts";
import type { RecoveryComposer } from "../../core/input/paste-guard.ts";
import { settledPtySnapshot, subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { InputTargetTimeout } from "../readiness/input-target-timeout.ts";

type LiveInputTargetOptions = {
  readonly terminal: ElwoodTerminal;
  readonly closing: AbortSignal;
  readonly composer: () => RecoveryComposer;
  readonly isInputBlocked: () => boolean;
  readonly hasLeftStarting: () => boolean;
  readonly warn: () => void;
};

export function bindLiveInputTarget({
  terminal,
  closing,
  composer,
  isInputBlocked,
  hasLeftStarting,
  warn,
}: LiveInputTargetOptions) {
  const timeout = new InputTargetTimeout(warn);
  let classified: TerminalSnapshot | undefined;
  let recognized = false;
  const isInputTargetRecognized = () => {
    const frame = settledPtySnapshot(terminal);
    if (!frame) return false;
    if (classified !== frame) {
      classified = frame;
      const native = composer();
      recognized = Boolean(
        native.emptyFrame() ?? native.workingEmptyFrame?.() ?? native.stagedFrame(),
      );
    }
    return recognized;
  };
  const update = () => {
    const knownHold = isInputBlocked();
    const unfamiliar = !(knownHold || isInputTargetRecognized());
    timeout.observe(hasLeftStarting() && unfamiliar);
    return knownHold || unfamiliar;
  };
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
    watch,
    wait: (signal: AbortSignal) => {
      throwIfInputAborted(signal);
      return update()
        ? writeWhenSafe(terminal, { blocked: update }, signal, () => undefined)
        : undefined;
    },
  };
}

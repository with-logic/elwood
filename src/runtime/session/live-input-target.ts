/** Bounds queued input until the CLI draws a usable native composer (C-API-76). */
import type { WatchInputTarget } from "../../core/control-queue/types.ts";
import { writeWhenSafe } from "../../core/input/abort.ts";
import type { RecoveryComposer } from "../../core/input/paste-guard.ts";
import { settledPtySnapshot, subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { InputTargetTimeout } from "../readiness/input-target-timeout.ts";

export function bindLiveInputTarget(
  terminal: ElwoodTerminal,
  closing: AbortSignal,
  composer: () => RecoveryComposer,
  blocked: () => boolean,
  live: () => boolean,
  warn: () => void,
) {
  const timeout = new InputTargetTimeout(warn);
  let classified: TerminalSnapshot | undefined;
  let recognized = false;
  const read = () => {
    const frame = settledPtySnapshot(terminal);
    if (!frame) return false;
    if (classified !== frame) {
      classified = frame;
      const native = composer();
      recognized = Boolean(
        native.emptyFrame() ?? native.workingEmptyFrame?.() ?? native.stagedFrame?.(),
      );
    }
    return recognized;
  };
  const update = () => {
    const held = blocked();
    const safe = !held && read();
    timeout.observe(live() && !(held || safe));
    return !safe;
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
    blocked: update,
    watch,
    wait: (signal: AbortSignal) =>
      writeWhenSafe(terminal, { blocked: update }, signal, () => undefined),
  };
}

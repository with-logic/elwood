/** Wire native Claude turn evidence before external listeners observe it (PRD §5.3). */
import type { ClaudeEventMap } from "../../../core/types.ts";
import type { TypedEmitter } from "../../../events/emitter.ts";
import { renderReceivedPty } from "../../../terminal/cursor.ts";
import type { ClaudeHookEvent } from "../../hooks/index.ts";
import { isClaudeInterruptRecord } from "../../transcript/interrupt.ts";
import type { ClaudeSessionImpl } from "../instance.ts";
import { createTranscriptWatcher, observeTranscript, type WarningSink } from "../transcript.ts";

export function wireClaudeNativeTurns(
  elwoodSessionId: string,
  emitter: TypedEmitter<ClaudeEventMap>,
  session: () => ClaudeSessionImpl | undefined,
  warnings: () => WarningSink,
) {
  emitter.on("activity", (event) => session()?.observeNativeTurnAttention(event));
  emitter.on("hook", (event) => session()?.observeClaudeTurnHook(event));
  emitter.on("status", ({ status }) => {
    if (status === "ready") session()?.retireClaudeTurn();
  });
  const watcher = createTranscriptWatcher(
    elwoodSessionId,
    emitter,
    warnings,
    undefined,
    (item, turnId, deliver) => {
      const active = session();
      if (!active) return;
      const observe = () => active.observeClaudeTurnRecord(item, turnId);
      const pending = isClaudeInterruptRecord(item) && renderReceivedPty(active.terminal);
      if (!pending) {
        observe();
        return;
      }
      const unchanged = active.stopCompletion.captureSubmissionGeneration();
      void pending.then(() => {
        if (unchanged() && !active.closing.signal.aborted) deliver(observe);
      });
    },
  );
  return {
    ...watcher,
    scanBeforeMessageWrite: () => {
      let caughtUp = true;
      // Finish each bounded slice before releasing an input that could belong to its successor.
      watcher.watcher.scan(() => {
        caughtUp = false;
      });
      return caughtUp;
    },
    observeHookTranscript: (event: ClaudeHookEvent) => observeTranscript(watcher.watcher, event),
  };
}

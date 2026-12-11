/** Contain an observed transcript delivery and emit its diagnostic once (PRD §5.4). */
import { types } from "node:util";
import type { TypedEmitter } from "../../events/emitter.ts";
import { ObserverErrors } from "../../events/observer-errors.ts";

/** Schedule one warning when delivery throws or rejects. Flush it before marking
 * delivery finished. Later rejections remain contained without another warning. */
export function createTranscriptObservation(
  emitter: Pick<TypedEmitter<Record<string, unknown>>, "observeRejections">,
  duringDelivery: <T>(work: () => T) => T,
  isFinished: () => boolean,
  warn: () => void,
) {
  let failure: "none" | "pending" | "reported" = "none";
  const rejections = new ObserverErrors();
  function flushPendingWarning(): void {
    if (failure !== "pending") return;
    failure = "reported";
    warn();
  }
  function report(): void {
    if (isFinished() || failure !== "none") return;
    failure = "pending";
    queueMicrotask(flushPendingWarning);
  }
  function deliver(work: () => unknown): void {
    if (isFinished()) return;
    try {
      // Public listener failures in an active hook keep the hook's observer diagnostic.
      const result = emitter.observeRejections(
        report,
        () => duringDelivery(work),
        () => !isFinished(),
      );
      if (types.isPromise(result)) rejections.observe(result, report, true);
    } catch {
      report();
    }
  }
  return { deliver, flushPendingWarning };
}

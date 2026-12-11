/** Keep a Stop with pending transcript reads from closing questions raised by its successor. */
import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import type { QuestionNotificationErrors } from "../../core/questions/notification-errors.ts";
import type { Candidate } from "./candidate.ts";

export const deferredStopClosures = new WeakMap<ElwoodActivityEvent, (close: () => void) => void>();

export function deferCandidateClosures(
  event: ElwoodActivityEvent,
  candidates: ReadonlyMap<string, Candidate>,
  notifications: QuestionNotificationErrors,
  close: (candidate: Candidate) => void,
): boolean {
  const defer = deferredStopClosures.get(event);
  if (!defer || candidates.size === 0) return false;
  const ending = [...candidates.values()];
  defer(() =>
    notifications.run(() => {
      for (const candidate of ending) {
        if (candidates.get(candidate.nativeKey) === candidate) close(candidate);
      }
    }),
  );
  return true;
}

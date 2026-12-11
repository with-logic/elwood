/** Report an unconfirmed Codex Enter only while it still owns the submission (C-API-31). */
import { outsideStopInput } from "../../core/stop-input.ts";
import type { SessionWarningSink } from "../../core/warnings/session.ts";
import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../runtime/session/submission-ledger.ts";
import { emitPromptStartUnconfirmed } from "./warnings.ts";

// Recorded starts arrive within 100 ms. The deadline tolerates a busy CLI.
const confirmationMs = 5_000;

export function armPromptDeadline(
  session: SessionWarningSink & {
    readonly elwoodSessionId: string;
    readonly submissionLedger?: SubmissionLedger;
  },
  owner: () => SubmissionIdentity | undefined,
  remove: () => boolean,
): NodeJS.Timeout {
  const timer = outsideStopInput(() =>
    setTimeout(() => {
      const removed = remove();
      const identity = owner();
      if (removed && (!identity || session.submissionLedger?.owns(identity)))
        emitPromptStartUnconfirmed(session, confirmationMs);
    }, confirmationMs),
  );
  timer.unref();
  return timer;
}

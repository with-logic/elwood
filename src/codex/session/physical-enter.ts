/** Track the owner and deadline of one physical Enter, excluding a queued Tab. */
import type { PreparedPaste } from "../../core/input/paste-guard.ts";
import { acceptanceSignalForSession } from "../../core/simple/acceptance-signal.ts";
import { outsideStopInput } from "../../core/stop-input.ts";
import type { SessionWarningSink } from "../../core/warnings/session.ts";
import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../runtime/session/submission-ledger.ts";
import { codexPromptConfirmationMs as confirmationMs } from "./prompt-receipt.ts";
import type { Submission } from "./shared-turn-echoes.ts";
import { emitPromptStartUnconfirmed } from "./warnings.ts";

export type InputConfirmationSession = SessionWarningSink & {
  readonly elwoodSessionId: string;
  readonly submissionLedger?: SubmissionLedger;
  readonly closing: { readonly signal: AbortSignal };
};

export function prepareEnter(
  session: InputConfirmationSession,
  prepared: PreparedPaste | undefined,
  payload: string,
  requiresNewStart: boolean,
  priorTurnId: string | undefined,
) {
  let forwarding = true;
  let identity: SubmissionIdentity | undefined;
  const entry: Submission = {
    acceptance: prepared?.acceptance,
    owner: () => identity ?? (forwarding ? session.submissionLedger?.pendingEnter : undefined),
    requiresNewStart,
    priorTurnId,
    normalizedPromptDigest:
      prepared?.normalizedPromptDigest ?? acceptanceSignalForSession(session).pastedDigest(payload),
  };
  return {
    entry,
    written() {
      identity = session.submissionLedger?.pendingEnter;
      forwarding = false;
    },
  };
}

export function watchEnter(
  session: InputConfirmationSession,
  entry: Submission,
  remove: () => boolean,
) {
  entry.timer = outsideStopInput(() =>
    setTimeout(() => {
      if (remove()) emitPromptStartUnconfirmed(session, confirmationMs);
    }, confirmationMs),
  );
  entry.timer.unref();
}

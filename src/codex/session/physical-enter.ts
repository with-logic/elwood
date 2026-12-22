/** Route initial Codex submission keys and track physical Enter ownership (C-API-73, C-API-81). */
import type { PasteDispatch, PreparedPaste } from "../../core/input/paste-guard.ts";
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
  readonly noteSharedEnter?: (turnId: string, owner: SubmissionIdentity | undefined) => void;
  readonly closing: { readonly signal: AbortSignal };
};

type ObserveWrite = (dispatch: () => void | Promise<void>) => void | Promise<void>;

/** Only the first physical key creates native submission ownership. */
export function observeFirstPromptKey(
  forward: PasteDispatch,
  prepared: PreparedPaste | undefined,
  enter: ObserveWrite,
  tab: ObserveWrite,
): PasteDispatch {
  let entered = false;
  return (data, dispatch) => {
    if (entered || (data !== "\r" && !(data === "\t" && prepared?.queuedDraft)))
      return forward(data, dispatch);
    entered = true;
    return forward(data, () => (data === "\r" ? enter(dispatch) : tab(dispatch)));
  };
}

export function matchPhysicalEnter(
  pending: ReadonlySet<Submission>,
  working: Submission | undefined,
  turnId: string,
  activeTurnId: string | undefined,
  digest: () => string,
): Submission | undefined {
  if (!(pending.size || working)) return undefined;
  const submitted = digest();
  const matches = (entry: Submission) =>
    entry.priorTurnId !== turnId && entry.normalizedPromptDigest === submitted;
  return (
    pending.values().find(matches) ??
    (working && activeTurnId === undefined && matches(working) ? working : undefined)
  );
}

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
    retainedPrompt: prepared?.retainedPrompt,
    owner: () => identity ?? (forwarding ? session.submissionLedger?.pendingEnter : undefined),
    requiresNewStart,
    priorTurnId,
    normalizedPromptDigest:
      prepared?.normalizedPromptDigest ?? acceptanceSignalForSession(session).pastedDigest(payload),
  };
  const { noteSharedEnter } = session;
  if (prepared?.acceptance && noteSharedEnter)
    prepared.onSharedTurn = (turnId) => noteSharedEnter(turnId, entry.owner());
  return {
    entry,
    write(dispatch: () => void | Promise<void>, reserve: () => (() => void) | undefined) {
      const release = reserve();
      let write: void | Promise<void>;
      try {
        write = dispatch();
      } catch (error) {
        // A synchronous refusal is before the key handoff. An async failure may follow it.
        release?.();
        throw error;
      }
      identity = session.submissionLedger?.pendingEnter;
      forwarding = false;
      return write;
    },
  };
}

export function watchEnter(
  session: InputConfirmationSession,
  entry: Submission,
  remove: () => boolean,
  prepared?: PreparedPaste,
) {
  if (prepared?.retainedPrompt) {
    const finish = prepared.finishDraftTracking;
    prepared.finishDraftTracking = () => {
      remove();
      finish?.();
    };
    return;
  }
  entry.timer = outsideStopInput(() =>
    setTimeout(() => {
      if (remove()) emitPromptStartUnconfirmed(session, confirmationMs);
    }, confirmationMs),
  );
  entry.timer.unref();
}

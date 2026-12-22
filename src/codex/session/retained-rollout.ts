/** Confirm a retained send from a fresh committed root user record (C-API-81). */

import type { SubmissionIdentity } from "../../runtime/session/submission-ledger.ts";
import { codexSubmittedDigest } from "../accepted-turn.ts";
import type { CodexQueuedPrompts } from "./queued-prompts.ts";
import type { Submission } from "./shared-turn-echoes.ts";

type RolloutClaim = {
  readonly digest: string;
  readonly confirm: () => void;
  readonly deferredOwner?: SubmissionIdentity;
};

export function watchRetainedRollout(
  session: object,
  pending: ReadonlySet<Submission>,
  queued: CodexQueuedPrompts,
  acceptQueued: (echo: {
    turnId: string;
    prompt: string;
    submittedDigest: string;
  }) => string | undefined,
  activeTurnId: () => string | undefined,
) {
  return (turnId: string, prompt: string, at: number): RolloutClaim | undefined => {
    const active = turnId === activeTurnId();
    const entry = pending.size === 1 ? pending.values().next().value : undefined;
    const retained = entry?.retainedPrompt;
    if (!(retained || queued.hasRetained)) return;
    const digest = codexSubmittedDigest(session, prompt);
    const match = queued.retainedRolloutMatch(digest, prompt, turnId, at);
    if (match !== "unmatched") {
      if (active && match === "confirmable")
        return {
          digest,
          confirm: () => {
            acceptQueued({ turnId, prompt, submittedDigest: digest });
          },
        };
      return;
    }
    if (
      entry?.normalizedPromptDigest !== digest ||
      entry.priorTurnId === turnId ||
      !retained?.canConfirmFromRollout(at)
    )
      return;
    const confirm = () => retained.confirm(turnId);
    if (active) return { digest, confirm };
    const owner = entry.owner();
    return owner && { deferredOwner: owner, digest, confirm };
  };
}

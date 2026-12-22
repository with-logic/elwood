/** Confirm a retained send from a fresh committed root user record (C-API-81). */
import { codexSubmittedDigest } from "../accepted-turn.ts";
import type { CodexQueuedPrompts } from "./queued-prompts.ts";
import type { Submission } from "./shared-turn-echoes.ts";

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
  return (turnId: string, prompt: string, at: number) => {
    if (turnId !== activeTurnId()) return;
    const entry = pending.size === 1 ? pending.values().next().value : undefined;
    if (!(entry?.retainedPrompt || queued.hasRetained)) return;
    const digest = codexSubmittedDigest(session, prompt);
    if (queued.ownsMatchingText(digest, prompt)) {
      if (queued.matchesRetainedRollout(digest, prompt, turnId, at))
        acceptQueued({ turnId, prompt, submittedDigest: digest });
      return;
    }
    if (
      entry?.normalizedPromptDigest === digest &&
      entry.priorTurnId !== turnId &&
      entry.retainedPrompt?.canConfirmFromRollout(at)
    )
      entry.retainedPrompt.confirm(turnId);
  };
}

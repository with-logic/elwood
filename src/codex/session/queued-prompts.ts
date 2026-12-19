/** A scheduled Tab has no physical Enter owner and can start after a younger paste. */
import { elwoodError } from "../../core/errors.ts";
import type { PreparedPaste } from "../../core/input/paste-guard.ts";
import { acceptanceSignalForSession } from "../../core/simple/acceptance-signal.ts";

type Intent = {
  readonly digest: string;
  readonly priorTurnId: string | undefined;
  readonly callerInput: AbortSignal | undefined;
  contested?: true;
};
const maxQueuedPrompts = 64;

export class CodexQueuedPrompts {
  private readonly pending: Intent[] = [];

  get hasUnmatched(): boolean {
    return this.pending.length > 0;
  }

  record(
    session: object,
    payload: string,
    priorTurnId: string | undefined,
    prepared: PreparedPaste,
  ) {
    if (this.pending.length >= maxQueuedPrompts)
      throw elwoodError("wait_timeout", "Too many Codex prompts are waiting for a native turn.");
    const digest =
      prepared.normalizedPromptDigest ?? acceptanceSignalForSession(session).pastedDigest(payload);
    const intent: Intent = { digest, priorTurnId, callerInput: prepared.queue?.callerInput };
    this.pending.push(intent);
    return () => {
      const index = this.pending.indexOf(intent);
      if (index >= 0) this.pending.splice(index, 1);
    };
  }

  /** The first hook with duplicate text does not tell us which write Codex used. */
  noteEnter(digest: string): void {
    for (const entry of this.pending) if (entry.digest === digest) entry.contested = true;
  }

  /** Unresolved or edited Tab text cannot corroborate a younger physical Enter. */
  take(turnId: string, digest: string, repeated = false): boolean {
    const index = this.pending.findIndex(
      (entry) => entry.priorTurnId !== turnId && entry.digest === digest,
    );
    if (index < 0) return this.pending.some((entry) => entry.callerInput?.aborted === true);
    // Keep ambiguous text in the bounded history. A later identical echo still
    // cannot establish which native turn actually came from Tab.
    if (!(repeated || this.pending[index]!.contested)) this.pending.splice(index, 1);
    return true;
  }
}

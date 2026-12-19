/** A scheduled Tab has no physical Enter owner and can start after a younger paste. */
import { elwoodError } from "../../core/errors.ts";
import type { PreparedPaste } from "../../core/input/paste-guard.ts";
import { acceptanceSignalForSession } from "../../core/simple/acceptance-signal.ts";

type Intent = {
  readonly digest: string;
  readonly priorTurnId: string | undefined;
  readonly matchesEditedPrompt: ((payload: string) => boolean) | undefined;
  readonly competingEnters: Set<symbol>;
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
    const intent: Intent = {
      digest,
      priorTurnId,
      matchesEditedPrompt: prepared.queue?.matchesEditedPrompt,
      competingEnters: new Set(),
    };
    this.pending.push(intent);
    return () => {
      const index = this.pending.indexOf(intent);
      if (index >= 0) this.pending.splice(index, 1);
    };
  }

  /** Each younger Enter can explain one distinct echo of the same text. */
  noteEnter(digest: string, payload: string): (() => void) | undefined {
    const intent = this.pending.find((entry) => matches(entry, digest, payload));
    if (!intent) return;
    const claim = Symbol();
    intent.competingEnters.add(claim);
    return () => intent.competingEnters.delete(claim);
  }

  /** Unresolved or edited Tab text cannot corroborate a younger physical Enter. */
  take(turnId: string, digest: string, payload: string, repeated = false): boolean {
    const index = this.pending.findIndex((entry) => matches(entry, digest, payload));
    if (index < 0) return false;
    const intent = this.pending[index]!;
    // Codex may reuse the active ID. This could be a same-turn echo, so keep the
    // intent without letting its text identify a younger physical Enter.
    if (repeated || intent.priorTurnId === turnId) return true;
    const claim = intent.competingEnters.values().next().value;
    if (claim === undefined) this.pending.splice(index, 1);
    else intent.competingEnters.delete(claim);
    return true;
  }
}

function matches(entry: Intent, digest: string, payload: string): boolean {
  return entry.digest === digest || entry.matchesEditedPrompt?.(payload) === true;
}

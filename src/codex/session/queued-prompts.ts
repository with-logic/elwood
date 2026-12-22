/** A scheduled Tab has no physical Enter owner and can start after a younger paste. */
import { elwoodError } from "../../core/errors.ts";
import type { PreparedPaste } from "../../core/input/paste-guard.ts";
import { acceptanceSignalForSession } from "../../core/simple/acceptance-signal.ts";

type Intent = {
  readonly digest: string;
  readonly matchesEditedPrompt: ((payload: string) => boolean) | undefined;
  readonly competingEnters: Set<symbol>;
  retained?: PreparedPaste["retainedPrompt"];
  readonly priorTurnId?: string | undefined;
};
const maxQueuedPrompts = 64;

export class CodexQueuedPrompts {
  private readonly pending: Intent[] = [];

  get hasUnmatched(): boolean {
    return this.pending.length > 0;
  }
  get hasRetained(): boolean {
    return this.pending.some((entry) => entry.retained !== undefined);
  }

  record(session: object, payload: string, prepared: PreparedPaste, priorTurnId?: string) {
    if (this.pending.length >= maxQueuedPrompts)
      throw elwoodError("wait_timeout", "Too many Codex prompts are waiting for a native turn.");
    const digest =
      prepared.normalizedPromptDigest ?? acceptanceSignalForSession(session).pastedDigest(payload);
    const intent: Intent = {
      digest,
      matchesEditedPrompt: prepared.queue?.matchesEditedPrompt,
      competingEnters: new Set(),
      retained: prepared.retainedPrompt,
      priorTurnId,
    };
    if (intent.retained) {
      const finish = prepared.finishDraftTracking;
      prepared.finishDraftTracking = () => {
        intent.retained = undefined;
        finish?.();
      };
    }
    this.pending.push(intent);
    const erase = () => {
      const index = this.pending.indexOf(intent);
      if (index >= 0) this.pending.splice(index, 1);
    };
    return { erase, digest };
  }

  /** A matching Tab intent blocks Enter attribution, even when it cannot be confirmed. */
  retainedRolloutMatch(
    digest: string,
    payload: string,
    turnId: string,
    at: number,
  ): "unmatched" | "blocked" | "confirmable" {
    const intent = this.pending.find((entry) => matches(entry, digest, payload));
    if (!intent) return "unmatched";
    return intent.digest === digest &&
      intent.priorTurnId !== turnId &&
      intent.competingEnters.size === 0 &&
      intent.retained?.canConfirmFromRollout(at) === true
      ? "confirmable"
      : "blocked";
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
  take(digest: string, payload: string, turnId?: string, expired = false): boolean {
    const index = this.pending.findIndex((entry) => matches(entry, digest, payload));
    if (index < 0) return false;
    const intent = this.pending[index]!;
    if (intent.retained && (expired || turnId === intent.priorTurnId || intent.digest !== digest))
      return false;
    // The caller retains seen echo identity independently from queue admission.
    const claim = intent.competingEnters.values().next().value;
    if (claim === undefined) {
      this.pending.splice(index, 1);
      if (turnId !== undefined && intent.digest === digest) intent.retained?.confirm(turnId);
    } else intent.competingEnters.delete(claim);
    return true;
  }
}

function matches(entry: Intent, digest: string, payload: string): boolean {
  return entry.digest === digest || entry.matchesEditedPrompt?.(payload) === true;
}

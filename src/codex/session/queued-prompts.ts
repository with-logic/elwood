/** A scheduled Tab has no physical Enter owner and can start after a younger paste. */
import { elwoodError } from "../../core/errors.ts";
import type { PreparedPaste } from "../../core/input/paste-guard.ts";
import { acceptanceSignalForSession } from "../../core/simple/acceptance-signal.ts";

type Intent = { readonly digest: string; readonly priorTurnId: string | undefined };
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
    const intent = { digest, priorTurnId };
    this.pending.push(intent);
    return () => {
      const index = this.pending.indexOf(intent);
      if (index >= 0) this.pending.splice(index, 1);
    };
  }

  /** Consume the older queued text before matching a younger Enter, including duplicate text. */
  take(turnId: string, digest: string): boolean {
    const index = this.pending.findIndex(
      (entry) => entry.priorTurnId !== turnId && entry.digest === digest,
    );
    if (index < 0) return false;
    this.pending.splice(index, 1);
    return true;
  }
}

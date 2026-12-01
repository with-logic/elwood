/**
 * Messages queued during a running Claude turn (PRD §5.4, C-API-62). Claude fires a queued
 * message's `UserPromptSubmit` with the running turn's prompt ID. When an interrupt cancels that
 * screening, Claude fires it again under a new prompt ID as it runs the message as its own turn.
 * A queued message stays pending until that second hook claims it or the transcript shows its
 * delivery: a `remove` queue operation inside the turn, or a `queued` user record as a new turn,
 * which Claude writes only after the second hook. Each entry stores the text digest and the
 * native turn ID from the first screening hook.
 */
import { isRecord } from "../../core/predicates.ts";
import { textDigest } from "./prompt-keys.ts";
import { userPromptRecord } from "./user-record.ts";

/** At most this many queued messages stay pending (PRD §5.4). */
const maxQueuedPrompts = 64;

export class ClaudeQueuedPrompts {
  private readonly pending: { readonly digest: string; readonly originTurnId: string }[] = [];

  get isEmpty(): boolean {
    return this.pending.length === 0;
  }

  queued(digest: string, originTurnId: string): void {
    this.pending.push({ digest, originTurnId });
    if (this.pending.length > maxQueuedPrompts) this.pending.shift();
  }

  observeRecord(item: unknown): void {
    if (this.isEmpty || !isRecord(item)) return;
    const delivered =
      item["type"] === "queue-operation"
        ? item["operation"] === "remove" && item["content"]
        : item["promptSource"] === "queued" && userPromptRecord(item)?.text;
    if (typeof delivered === "string") this.claimOriginTurnId(textDigest(delivered));
  }

  clear(): void {
    this.pending.length = 0;
  }

  /** Claim one queued message and return the turn ID its hook first used. */
  claimOriginTurnId(digest: string): string | undefined {
    const index = this.pending.findIndex((entry) => entry.digest === digest);
    const matched = this.pending[index];
    if (matched === undefined) return undefined;
    this.pending.splice(index, 1);
    return matched.originTurnId;
  }
}

/** Keep delayed Codex submit echoes from claiming a newer physical Enter (C-API-73). */
import { digestPrompt } from "../../core/input/prompt-digest.ts";

const maxUnresolvedDigests = 64;

export class ExpiredCodexPrompts {
  private readonly owners = new Map<string, () => boolean>();
  // Beyond the exact history, retain two-byte digest prefixes. A collision can only
  // withhold attribution. One extra timeout must not disown every later native turn.
  private overflow: { prefixes: Uint8Array; ownsFirst: () => boolean } | undefined;

  remember(digest: string, stillOwnsInput: () => boolean): void {
    // Keep the earliest owner when several identical sends expire.
    if (this.owners.has(digest)) return;
    if (this.owners.size < maxUnresolvedDigests) this.owners.set(digest, stillOwnsInput);
    else {
      this.overflow ??= { prefixes: new Uint8Array(65_536), ownsFirst: stillOwnsInput };
      this.overflow.prefixes[Number.parseInt(digest.slice(0, 4), 16)] = 1;
    }
  }

  mayBelongToEarlierEnter(prompt: string): boolean {
    if (!this.owners.size) return false;
    const digest = digestPrompt(prompt);
    const ownsExact = this.owners.get(digest);
    if (ownsExact) return !ownsExact();
    const overflow = this.overflow;
    return !!overflow?.prefixes[Number.parseInt(digest.slice(0, 4), 16)] && !overflow.ownsFirst();
  }
}

/** Ordered matching of verified rollout starts to pending Codex Enters (C-API-31). */
import type { PreparedPaste, RecoveryCheck } from "../../core/input/paste-guard.ts";
import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../runtime/session/submission-ledger.ts";

const retentionLimit = 64;
export type StartOwner = SubmissionIdentity | "ambiguous" | undefined;
export type StartSlot = {
  turnId?: string;
  readonly owner: () => SubmissionIdentity | undefined;
  readonly confirm?: () => void;
};

type PasteOwner = { owner: () => SubmissionIdentity | undefined; confirmed: boolean };

export class CodexRolloutStarts {
  private readonly pasteOwners = new WeakMap<PreparedPaste, PasteOwner>();
  private verifiedStarts = 0;
  private distinctStarts = 0;
  private readonly waiting: StartSlot[] = [];
  private readonly observed = new Map<string, StartSlot>();
  private lostPredecessor = false;

  captureRecovery(
    recovery: RecoveryCheck,
    needsDistinctStart: boolean,
    ledger: SubmissionLedger | undefined,
    prepared: PreparedPaste | undefined,
  ): RecoveryCheck {
    if (prepared && ledger) {
      const predecessor = ledger.current;
      const paste: PasteOwner = { owner: () => predecessor, confirmed: false };
      this.pasteOwners.set(prepared, paste);
      return {
        revoked: () => {
          const owner = paste.owner();
          return paste.confirmed || (owner ? !ledger.owns(owner) : ledger.current !== undefined);
        },
      };
    }
    const generation = needsDistinctStart ? () => this.distinctStarts : () => this.verifiedStarts;
    const before = generation();
    return { revoked: () => generation() !== before || recovery.revoked() };
  }

  noteStart(distinct: boolean): void {
    this.verifiedStarts++;
    if (distinct) this.distinctStarts++;
  }

  bindPaste(prepared: PreparedPaste | undefined, owner: StartSlot["owner"]): void {
    const paste = prepared && this.pasteOwners.get(prepared);
    if (paste) paste.owner = owner;
  }

  confirmPaste(prepared: PreparedPaste | undefined): void {
    const paste = prepared && this.pasteOwners.get(prepared);
    if (paste) paste.confirmed = true;
  }

  stage(slot: StartSlot): void {
    if (this.waiting.length === retentionLimit) {
      this.waiting.shift();
      this.lostPredecessor = true;
    }
    this.waiting.push(slot);
  }

  withdraw(slot: StartSlot): void {
    const index = this.waiting.indexOf(slot);
    if (index >= 0 && slot.turnId === undefined) this.waiting.splice(index, 1);
  }

  hasEarlierStart(slot: StartSlot): boolean {
    return this.lostPredecessor || (this.waiting[0] !== undefined && this.waiting[0] !== slot);
  }

  physicalOwnerOf(turnId: string): StartOwner {
    const slot = this.observed.get(turnId);
    return slot?.confirm ? (slot.owner() ?? "ambiguous") : undefined;
  }

  match(turnId: string, canClaimUnnamed: boolean): StartSlot | "ambiguous" | undefined {
    if (this.observed.has(turnId)) return "ambiguous";
    const named = this.waiting.findIndex((slot) => slot.turnId === turnId);
    if (named >= 0) this.lostPredecessor = false;
    else if (this.lostPredecessor || !canClaimUnnamed) return "ambiguous";
    const index = named >= 0 ? named : this.waiting.findIndex((slot) => slot.turnId === undefined);
    if (index < 0) return this.waiting.length ? "ambiguous" : undefined;
    const slot = this.waiting[index]!;
    this.waiting.splice(0, index + 1);
    this.observed.set(turnId, slot);
    if (this.observed.size > retentionLimit)
      this.observed.delete(this.observed.keys().next().value!);
    return slot;
  }
}

/** Ordered matching of verified rollout starts to pending Codex Enters (C-API-31). */
import type { PreparedPaste, RecoveryCheck } from "../../core/input/paste-guard.ts";
import { onCallerInput } from "../../runtime/session/session-input.ts";
import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../runtime/session/submission-ledger.ts";
import { UnmatchedSubmitStarts } from "./unmatched-submit-starts.ts";

const retentionLimit = 64;
export type StartOwner = SubmissionIdentity | "ambiguous" | undefined;
export type StartSlot = {
  turnId?: string;
  endedWithoutStart?: true;
  readonly owner: () => SubmissionIdentity | undefined;
  readonly confirm?: () => void;
  readonly priorTurnId?: string | undefined;
  readonly normalizedPromptDigest?: string;
};

type PasteOwner = { owner: () => SubmissionIdentity | undefined; confirmed: boolean };

export class CodexRolloutStarts {
  private readonly pasteOwners = new WeakMap<PreparedPaste, PasteOwner>();
  private verifiedStarts = 0;
  private distinctStarts = 0;
  private readonly waiting: StartSlot[] = [];
  private readonly observed = new Map<string, StartSlot>();
  private readonly unmatched = new UnmatchedSubmitStarts();
  private lostPredecessor = false;
  private unmatchedCallerInput = false;

  watchCallerInput(terminal: { readonly xterm: object }, closing: AbortSignal): void {
    // Caller activity is a second explanation for a hook whose text cannot identify a paste.
    const unsubscribe = onCallerInput(terminal, () => {
      this.unmatchedCallerInput = true;
    });
    closing.addEventListener("abort", unsubscribe, { once: true });
  }

  rememberUnmatched(turnId: string): void {
    this.unmatchedCallerInput = false;
    this.unmatched.remember(turnId);
  }

  isFirstVerifiedStart(turnId: string): boolean {
    return !this.unmatched.excludesStart(turnId);
  }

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

  markUnpairedEnd(slot: StartSlot): boolean {
    if (this.hasEarlierStart(slot)) return false;
    slot.endedWithoutStart = true;
    return true;
  }

  get hasUnaliasedEndedEnter(): boolean {
    return this.waiting.some((slot) => slot.turnId === undefined && slot.endedWithoutStart);
  }

  matchEcho(
    turnId: string,
    digest: string,
    pending: Iterable<StartSlot>,
    working: StartSlot | undefined,
    ledger: SubmissionLedger | undefined,
  ): StartSlot | "ambiguous" | undefined {
    const matches = (slot: StartSlot) =>
      slot.turnId === undefined &&
      slot.priorTurnId !== turnId &&
      slot.normalizedPromptDigest === digest;
    // A slot outlives its deadline. Identifying that Enter lets a subsequent identical prompt
    // match its own echo even when no rollout start was observed for the earlier turn.
    const exact =
      Iterator.from(pending).find(matches) ??
      (working && matches(working) ? working : undefined) ??
      this.waiting.find((slot) => slot.endedWithoutStart && matches(slot));
    if (exact) {
      return this.lostPredecessor || this.waiting.some((slot) => slot !== exact && matches(slot))
        ? "ambiguous"
        : exact;
    }
    if (this.observed.has(turnId)) return "ambiguous";
    if (!ledger || this.unmatchedCallerInput) return undefined;
    const current = ledger.pendingEnter ?? ledger.current;
    if (!current) return undefined;
    const live =
      working?.owner() === current
        ? working
        : Iterator.from(pending).find((slot) => slot.owner() === current);
    if (!live || live.priorTurnId === turnId) return undefined;
    // Textless and rewritten echoes need a single physical candidate, with no earlier unnamed
    // submission (including rendered-only work) that could account for the native ID.
    return this.lostPredecessor ||
      this.waiting.some((slot) => slot !== live && slot.turnId === undefined)
      ? "ambiguous"
      : live;
  }

  physicalOwnerOf(turnId: string): StartOwner {
    const observed = this.observed.get(turnId);
    const slot = observed?.confirm ? observed : this.waiting.find((item) => item.turnId === turnId);
    return slot?.confirm ? (slot.owner() ?? "ambiguous") : undefined;
  }

  match(turnId: string, canClaimUnnamed: boolean): StartSlot | "ambiguous" | undefined {
    if (this.observed.has(turnId)) return "ambiguous";
    const named = this.waiting.findIndex((slot) => slot.turnId === turnId);
    // A named anchor accounts for all earlier ordinal slots, even when overflow hid some.
    // Without an anchor, claim only the earliest unnamed slot when the order is intact.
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

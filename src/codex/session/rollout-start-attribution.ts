/** Attribute ordered verified starts to physical Enters independently of delivery timers (C-API-31). */
import type { PreparedPaste, RecoveryCheck } from "../../core/input/paste-guard.ts";

export type RolloutStartSlot = { turnId?: string; confirmStart?: () => void };
type PasteStart = { confirmed: boolean };

// Bound retained Enter and screen evidence during an extended unread rollout.
const maxUnobservedStarts = 64;

export class RolloutStartAttribution {
  private readonly unobserved: RolloutStartSlot[] = [];
  private earlierStartUnknown = false;
  private lastVerifiedId: string | undefined;
  lastVerifiedEnterTurnId: string | undefined;
  private verifiedStarts = 0;
  private distinctStarts = 0;
  private unattributedStarts = 0;
  private readonly pasteStarts = new WeakMap<PreparedPaste, PasteStart>();

  /** Ordinary recovery follows its own Enter. A fresh unattributed start can
   * also supersede staged input before that Enter. Guidance tracks its turn. */
  captureRecovery(
    recovery: RecoveryCheck,
    distinct: boolean,
    prepared: PreparedPaste | undefined,
  ): RecoveryCheck {
    if (!prepared) {
      const generation = distinct ? () => this.distinctStarts : () => this.verifiedStarts;
      const before = generation();
      return { revoked: () => generation() !== before || recovery.revoked() };
    }
    const start = { confirmed: false };
    this.pasteStarts.set(prepared, start);
    const external = this.unattributedStarts;
    return {
      revoked: () => start.confirmed || external !== this.unattributedStarts || recovery.revoked(),
    };
  }

  noteStart(distinct: boolean, unattributed: boolean): void {
    this.verifiedStarts++;
    if (distinct) this.distinctStarts++;
    if (distinct && unattributed) this.unattributedStarts++;
  }

  pasteStart(prepared: PreparedPaste | undefined): PasteStart | undefined {
    return prepared && this.pasteStarts.get(prepared);
  }

  add(slot: RolloutStartSlot): void {
    if (this.unobserved.length === maxUnobservedStarts) {
      this.unobserved.shift();
      this.earlierStartUnknown = true;
    }
    this.unobserved.push(slot);
  }

  /** A failed write can withdraw a reservation unless it already has native evidence. */
  withdraw(slot: RolloutStartSlot): boolean {
    const index = this.unobserved.indexOf(slot);
    if (index === -1 || slot.turnId !== undefined) return false;
    this.unobserved.splice(index, 1);
    return true;
  }

  /** Return the consumed Enter or screen-only placeholder. Undefined permits an
   * unattributed start; ambiguous evidence cannot confirm any Enter. */
  observe(turnId: string, canClaimUnnamed: boolean): RolloutStartSlot | "ambiguous" | undefined {
    if (turnId === this.lastVerifiedId) return "ambiguous";
    this.lastVerifiedId = turnId;
    const known = this.unobserved.findIndex((slot) => slot.turnId === turnId);
    // Everything before a named start has already passed in the ordered rollout.
    if (known !== -1) this.earlierStartUnknown = false;
    if (this.earlierStartUnknown || (known === -1 && !canClaimUnnamed)) return "ambiguous";
    const index =
      known === -1 ? this.unobserved.findIndex((slot) => slot.turnId === undefined) : known;
    if (index === -1) return undefined;
    const slot = this.unobserved[index]!;
    if (slot.confirmStart) this.lastVerifiedEnterTurnId = turnId;
    this.unobserved.splice(0, index + 1);
    return slot;
  }
}

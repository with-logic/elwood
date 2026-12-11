/** Resolve Codex root IDs to session submission owners (PRD §7A.3). */
import { maxNativeTurnIdCodeUnits } from "../../runtime/session/prompt-submissions/history.ts";
import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../runtime/session/submission-ledger.ts";
import type { CodexRolloutBoundary } from "../transcript/turn-end.ts";

const recentTurnLimit = 64;
type End = Extract<CodexRolloutBoundary, { phase: "end" }>;
type Ending = { readonly cause: End["type"]; finalize: (() => void) | undefined };
type Root = {
  readonly id: string;
  readonly owner: SubmissionIdentity;
  verified: boolean;
  ended: boolean;
  ending: Ending | undefined;
};

export class CodexNativeTurns {
  private root: Root | undefined;
  private provisional: Root | undefined;
  private readonly retired = new Set<string>();
  private readonly ledger: SubmissionLedger;

  constructor(ledger: SubmissionLedger) {
    this.ledger = ledger;
  }

  private get currentRoot(): Root | undefined {
    const provisional = this.provisional;
    if (provisional && provisional.owner === this.ledger.pendingEnter) return provisional;
    this.provisional = undefined;
    if (provisional && provisional.owner === this.ledger.current) this.promote(provisional);
    const root = this.root;
    return root && this.ledger.owns(root.owner) ? root : undefined;
  }

  acceptsId(id: string): boolean {
    return id.length <= maxNativeTurnIdCodeUnits && id.trim() !== "" && !this.retired.has(id);
  }

  submitted(id: string, entered: SubmissionIdentity | undefined): void {
    if (this.currentRoot?.id !== id) this.bind(id, entered);
  }

  started(id: string, entered: SubmissionIdentity | undefined): boolean {
    let root = this.currentRoot;
    if (root?.id !== id) {
      // A different rollout start may precede the still-unverified submitted hook owner.
      if (root && !root.verified && !root.ended) return false;
      root = this.bind(id, entered);
    }
    if (!root || root.verified || root.ended) return false;
    root.verified = true;
    return true;
  }

  private bind(id: string, entered: SubmissionIdentity | undefined): Root | undefined {
    const prior = this.root;
    if (!this.acceptsId(id) || prior?.id === id) return undefined;
    const current = this.ledger.current;
    // An unaliased physical Enter needs corroboration specific to that Enter.
    const owner =
      entered ?? (current === prior?.owner ? this.ledger.admitNativeStart(current) : undefined);
    if (!(owner && this.ledger.owns(owner)) || prior?.owner === owner) return undefined;
    const root: Root = { id, owner, verified: false, ended: false, ending: undefined };
    if (owner === this.ledger.pendingEnter) this.provisional = root;
    else this.promote(root);
    return root;
  }

  private promote(root: Root): void {
    if (this.root) {
      this.retired.add(this.root.id);
      if (this.retired.size > recentTurnLimit)
        this.retired.delete(this.retired.values().next().value!);
    }
    this.root = root;
  }

  captureStop(id: string): () => boolean {
    const currentAtReceipt = this.currentRoot;
    const root = currentAtReceipt ?? this.root;
    const owner = this.ledger.pendingEnter ?? this.ledger.current;
    if (
      !this.acceptsId(id) ||
      (root && (root !== currentAtReceipt || root.id !== id || root.ended))
    )
      return () => false;
    return () => {
      const current = this.currentRoot;
      if (current) return current.id === id && (owner === undefined || current.owner === owner);
      return (
        root === undefined &&
        (owner
          ? this.ledger.owns(owner)
          : this.ledger.current === undefined && this.ledger.pendingEnter === undefined)
      );
    };
  }

  observeEnd(end: End, finalize?: () => void): (() => void) | undefined {
    const root = this.currentRoot;
    if (root?.id === end.turnId && !root.ended) root.ending = { cause: end.type, finalize };
    else if (!(this.root || this.provisional)) return finalize;
    return undefined;
  }

  get hasPendingEnd(): boolean {
    return this.currentRoot?.ending !== undefined;
  }

  get hasVerifiedOwner(): boolean {
    return this.currentRoot?.verified === true;
  }

  settleEnd(
    caughtUp: () => boolean,
    blocked: () => boolean,
    apply: (cause: End["type"]) => void,
  ): void {
    const root = this.currentRoot;
    const end = root?.ending;
    if (!(end && caughtUp()) || this.currentRoot !== root) return;
    const finalize = end.finalize;
    end.finalize = undefined;
    finalize?.();
    if (this.currentRoot !== root || root.ending !== end || blocked()) return;
    this.markEnded();
    apply(end.cause);
  }

  markEnded(): void {
    const root = this.currentRoot;
    if (!root) return;
    root.ended = true;
    root.ending = undefined;
  }
}

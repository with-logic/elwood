/** Resolve Codex root IDs to session submission owners (PRD §7A.3). */
import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../runtime/session/submission-ledger.ts";
import { CodexRootHistory } from "./root-history.ts";
import type { End, RootTurn } from "./root-turn.ts";

export class CodexNativeTurns {
  private authenticatedSubmits = 0;
  private root: RootTurn | undefined;
  private provisional: RootTurn | undefined;
  private unaliasedEndOwner: SubmissionIdentity | undefined;
  private readonly history = new CodexRootHistory();
  private readonly ledger: SubmissionLedger;
  private readonly onVerifiedEnd: ((turnId: string) => void) | undefined;

  constructor(ledger: SubmissionLedger, onVerifiedEnd?: (turnId: string) => void) {
    this.ledger = ledger;
    this.onVerifiedEnd = onVerifiedEnd;
  }
  private resolveCurrentRoot(): RootTurn | undefined {
    const provisional = this.provisional;
    if (provisional && provisional.owner === this.ledger.pendingEnter) return provisional;
    if (provisional && provisional.owner === this.ledger.current) this.promote(provisional);
    else if (provisional) this.retireId(provisional.turnId);
    this.provisional = undefined;
    const root = this.root;
    return root && this.ledger.owns(root.owner) ? root : undefined;
  }
  /** Resolve provisional ownership before testing the ID against history. */
  acceptsRootTurnId(turnId: string): boolean {
    this.resolveCurrentRoot();
    return this.history.accepts(turnId);
  }

  submitted(turnId: string, entered: SubmissionIdentity | undefined, queued = false): void {
    this.authenticatedSubmits++;
    const current = this.resolveCurrentRoot();
    const root = current?.turnId === turnId ? current : this.bind(turnId, entered, !queued);
    if (root) root.submitted = true;
  }

  started(turnId: string, entered: SubmissionIdentity | undefined, onSupersededEnd?: () => void) {
    let root = this.resolveCompletionRoot();
    if (root?.turnId !== turnId) {
      // Until a matching end, a different start can predate the submit hook.
      const end = root?.ending;
      if (root && !root.verified && !root.ended && !end) return false;
      root = this.bind(turnId, entered);
      if (root && end && !end.reportedHold) onSupersededEnd?.();
    }
    if (!root || root.verified || root.ended) return false;
    root.verified = true;
    return true;
  }

  private bind(
    turnId: string,
    entered: SubmissionIdentity | undefined,
    authenticatedSubmit = false,
  ): RootTurn | undefined {
    const prior = this.root;
    if (!this.history.accepts(turnId) || prior?.turnId === turnId) return undefined;
    const current = this.ledger.current;
    // A physical Enter without a native root ID needs evidence identifying that Enter.
    const canAdmit =
      current === prior?.owner ||
      current === prior?.sharedEnter ||
      (authenticatedSubmit && current === this.unaliasedEndOwner);
    const owner = entered ?? (canAdmit ? this.ledger.admitNativeStart(current) : undefined);
    if (!(owner && this.ledger.owns(owner)) || prior?.owner === owner) return undefined;
    const root: RootTurn = { turnId, owner, verified: false, ended: false, ending: undefined };
    if (owner === this.ledger.pendingEnter) {
      if (this.provisional) this.retireId(this.provisional.turnId);
      this.provisional = root;
    } else this.promote(root);
    return root;
  }
  private promote(root: RootTurn): void {
    if (this.root) this.retireId(this.root.turnId);
    this.root = root;
  }
  private retireId(turnId: string, owner?: SubmissionIdentity): void {
    const root = this.provisional?.turnId === turnId ? this.provisional : this.root;
    const retainForLaunch =
      root?.turnId === turnId && !root.ended && (root.submitted || root.ending);
    this.history.retire(turnId, retainForLaunch ? "launch" : "recent", owner);
  }

  /** The submit echo disproved ownership, even if its rollout start arrived first. */
  disown(turnId: string): void {
    this.retireId(turnId, this.ledger.pendingEnter ?? this.ledger.current);
    if (this.root?.turnId === turnId) this.root = undefined;
    if (this.provisional?.turnId === turnId) this.provisional = undefined;
  }

  /** This hook can hold input for a permission without gaining receipt or Stop authority. */
  ambiguousPermissionOwner(turnId: string) {
    const owner = this.history.ambiguousPermissionOwner(turnId);
    return owner && this.ledger.owns(owner) ? owner : undefined;
  }

  readonly noteSharedEnter = (turnId: string, owner: SubmissionIdentity | undefined) => {
    const root = this.root;
    if (root?.turnId === turnId && !root.ending && owner && this.ledger.owns(owner))
      root.sharedEnter = owner;
  };
  /** Stop, rendered completion and rollout scans share this Enter. Tool permissions keep their owner. */
  private resolveCompletionRoot(allowShared = true): RootTurn | undefined {
    const current = this.resolveCurrentRoot();
    const root = this.root;
    if (current || !allowShared) return current;
    return root?.sharedEnter && this.ledger.owns(root.sharedEnter) ? root : undefined;
  }

  captureStop(turnId: string, canShare?: () => boolean): () => boolean {
    const currentAtReceipt = this.resolveCompletionRoot(canShare?.());
    // Only the original submit can arrive late. Even a repeat during Stop is ambiguous.
    const submitLimit = this.authenticatedSubmits + (currentAtReceipt?.submitted ? 0 : 1);
    const root = currentAtReceipt ?? this.root;
    const owner = this.ledger.pendingEnter ?? this.ledger.current;
    if (
      !this.history.accepts(turnId) ||
      (root && (root !== currentAtReceipt || root.turnId !== turnId || root.ended))
    )
      return () => false;
    return () => {
      const current = this.resolveCompletionRoot(canShare?.());
      if (this.authenticatedSubmits > submitLimit || !this.history.accepts(turnId)) return false;
      if (owner && !this.ledger.owns(owner)) return false;
      if (current) return current.turnId === turnId;
      return !root && (owner !== undefined || !(this.ledger.current || this.ledger.pendingEnter));
    };
  }

  /** Defer owned endings until catch-up. Only fresh, unbound IDs can finalize directly. */
  observeEnd(end: End, finalize?: () => void, needsProof = false) {
    const root = this.resolveCompletionRoot();
    if (root?.turnId === end.turnId) {
      if (root.ended) this.history.retainForLaunchIfSpace(end.turnId);
      if (root.ended && !needsProof) return undefined;
      root.ending = { cause: end.type, finalize: root.ended ? undefined : finalize };
    } else if (!(this.root || this.provisional) && this.history.accepts(end.turnId))
      return finalize;
    return undefined;
  }

  captureHeldEnd() {
    const end = this.resolveCompletionRoot()?.ending;
    return end?.reportedHold ? () => this.resolveCompletionRoot()?.ending === end : undefined;
  }
  get hasPendingEnd(): boolean {
    return this.resolveCompletionRoot()?.ending !== undefined;
  }
  get hasVerifiedCompletionRoot(): boolean {
    return this.resolveCompletionRoot()?.verified === true;
  }
  resolveRootOwner(turnId: string, phase: "live" | "ended" = "live") {
    const root = phase === "ended" ? this.resolveCompletionRoot() : this.resolveCurrentRoot();
    return root?.turnId === turnId && root.ended === (phase === "ended") ? root.owner : undefined;
  }
  settleEnd(checks: {
    readonly isCaughtUp: () => boolean;
    readonly isInputBlocked: () => boolean;
    readonly recordHold: () => void;
    readonly apply: (cause: End["type"]) => void;
  }): void {
    const root = this.resolveCompletionRoot();
    const end = root?.ending;
    if (!(end && checks.isCaughtUp()) || this.resolveCompletionRoot() !== root) return;
    const finalize = end.finalize;
    end.finalize = undefined;
    finalize?.();
    if (this.resolveCompletionRoot() !== root || root.ending !== end) return;
    if (checks.isInputBlocked()) {
      if (!end.reportedHold) {
        end.reportedHold = true;
        checks.recordHold();
      }
      return;
    }
    const wasEnded = root.ended;
    this.markEnded(true);
    if (!wasEnded) checks.apply(end.cause);
  }
  markEnded(verified = false): void {
    const root = this.resolveCompletionRoot();
    if (!root) {
      this.unaliasedEndOwner = this.ledger.pendingEnter ?? this.ledger.current;
      return;
    }
    this.retireId(root.turnId);
    root.ended = true;
    if (verified) {
      root.ending = undefined;
      this.onVerifiedEnd?.(root.turnId);
    }
  }
}

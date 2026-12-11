/** Correlate Claude raw Enter evidence with its authenticated submit and deferred endings (C-HOOK-11). */
import type {
  PendingRawStart,
  SubmissionIdentity,
  SubmissionLedger,
} from "../../runtime/session/submission-ledger.ts";
import { unheardInputLimitMs } from "./guidance/ledger.ts";

const carriageReturn = 0x0d;
const lineFeed = 0x0a;

export function isRawEnter(input: string | Uint8Array): boolean {
  if (typeof input === "string") return input.endsWith("\r") || input.endsWith("\r\n");
  const last = input.at(-1);
  return last === carriageReturn || (last === lineFeed && input.at(-2) === carriageReturn);
}

type OpenTurn = { readonly promptId: string | undefined };
export class ClaudeRawStarts {
  private openTurn: OpenTurn | undefined;
  private accepted:
    | {
        readonly identity: SubmissionIdentity;
        readonly predecessorTurn: OpenTurn | undefined;
        readonly promptId: string | undefined;
      }
    | undefined;
  private observing: PendingRawStart | undefined;
  private expiry: ReturnType<typeof setTimeout> | undefined;
  private deferredEnd: (() => void) | undefined;
  private readonly ledger: SubmissionLedger;
  private readonly reportDeferredEndFailure: () => void;

  constructor(ledger: SubmissionLedger, reportDeferredEndFailure: () => void) {
    this.ledger = ledger;
    this.reportDeferredEndFailure = reportDeferredEndFailure;
  }

  reserve(warnUnheard: () => void): void {
    if (!this.ledger.pendingRawStart) this.deferredEnd = undefined;
    const reservation = this.ledger.reserveRawStart();
    clearTimeout(this.expiry);
    this.expiry = setTimeout(() => {
      if (this.ledger.pendingRawStart !== reservation) return;
      warnUnheard();
      this.settle(reservation, "cancelled");
    }, unheardInputLimitMs);
    this.expiry.unref?.();
  }

  /** Only the first authenticated main submit can claim this raw reservation. */
  captureSubmit(): PendingRawStart | undefined {
    const reservation = this.ledger.pendingRawStart;
    if (!reservation || this.observing === reservation) return undefined;
    this.observing = reservation;
    clearTimeout(this.expiry);
    return reservation;
  }

  /** A verified native command UI can consume Enter without a submit hook. */
  cancelUnheard(): void {
    const reservation = this.ledger.pendingRawStart;
    if (reservation && reservation !== this.observing) {
      clearTimeout(this.expiry);
      this.settle(reservation, "cancelled");
    }
  }

  settle(
    reservation: PendingRawStart,
    outcome: "accepted" | "cancelled",
    promptId?: string,
  ): "accepted" | "cancelled" | "stale" {
    if (!this.ledger.settleRawStart(reservation, outcome)) return "stale";
    const release = this.deferredEnd;
    this.deferredEnd = undefined;
    this.observing = undefined;
    if (outcome === "accepted") {
      this.accepted = { identity: reservation.identity, predecessorTurn: this.openTurn, promptId };
      this.open(promptId);
    } else {
      try {
        release?.();
      } catch {
        this.reportDeferredEndFailure();
      }
    }
    return outcome;
  }

  open(promptId: string | undefined): void {
    this.openTurn = { promptId };
  }

  namesOpenTurn(promptId: string | undefined): boolean {
    return promptId !== undefined && this.openTurn?.promptId === promptId;
  }

  /** If both the open predecessor and its raw successor used p1, a Stop(p1) owns neither yet. */
  ambiguousEnd(promptId: string | undefined): boolean {
    const accepted = this.accepted;
    if (!accepted || this.ledger.current !== accepted.identity) return false;
    if (promptId === undefined) return accepted.predecessorTurn !== undefined;
    const earlierId = accepted.predecessorTurn?.promptId;
    return (
      promptId !== accepted.promptId ||
      earlierId === promptId ||
      (accepted.predecessorTurn !== undefined && earlierId === undefined)
    );
  }

  captureAcceptedRawStart(): () => boolean {
    const accepted = this.accepted;
    return () => this.accepted === accepted;
  }

  end(promptId: string | undefined): void {
    if (promptId === undefined || this.openTurn?.promptId === promptId) this.openTurn = undefined;
  }

  deferEnd(publish: () => void): boolean {
    if (!this.ledger.pendingRawStart) return false;
    this.deferredEnd ??= publish;
    return true;
  }

  close(): void {
    clearTimeout(this.expiry);
    const reservation = this.ledger.pendingRawStart;
    if (reservation) this.ledger.settleRawStart(reservation, "cancelled");
    this.deferredEnd = undefined;
    this.observing = undefined;
  }
}

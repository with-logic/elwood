/** Bound native candidate identities and publication state for PRD §4 adapters. */
import { QuestionNotificationErrors } from "../../core/questions/notification-errors.ts";
import type { QuestionRegistry } from "../../core/questions/registry.ts";
import type { QuestionCloseReason } from "../../core/questions/types.ts";
import { AnswerExpectations } from "./acceptance.ts";
import {
  type AcceptedQueuedCandidate,
  availableAcceptedQueuedSnapshot,
  type Candidate,
  candidateGroups,
  createCandidate,
  type QueuedCandidate,
} from "./candidate.ts";
import { candidateCallAccepted } from "./candidate-acceptance.ts";
import { CandidateAuthority } from "./candidate-authority.ts";
import { finishCandidateDisable } from "./candidate-disable.ts";
import { publishCandidateRequest } from "./candidate-publication.ts";
import { hasCandidateReservation } from "./candidate-reservation.ts";
import { QuestionBudget } from "./limits.ts";
import type { QuestionCall } from "./records.ts";

export type { Candidate } from "./candidate.ts";

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] };
type CloseCause = QuestionCloseReason | "adapter_unavailable";

export class CandidateStore {
  protected readonly expectations = new AnswerExpectations();
  private readonly records = new Map<string, Mutable<Candidate>>();
  /** Live readonly catalog; candidate object identity survives acceptance/publication. */
  get candidates(): ReadonlyMap<string, Candidate> {
    return this.records;
  }
  private readonly unpublished = new Set<Candidate>();
  private accepted: readonly AcceptedQueuedCandidate[] | undefined;
  private readonly budget = new QuestionBudget();
  private readonly notifications = new QuestionNotificationErrors();
  protected disabled = false;
  protected mutationEpoch = 0;
  private opaqueReservation = false;
  protected readonly authority = new CandidateAuthority();
  protected readonly registry: QuestionRegistry;
  private readonly onDisabled: (() => void) | undefined;
  constructor(registry: QuestionRegistry, onDisabled?: () => void) {
    this.registry = registry;
    this.onDisabled = onDisabled;
  }
  /** Defer known registry observer failures until independent native work finishes. */
  batchNotifications<T>(operation: () => T): T {
    return this.notifications.run(operation);
  }
  hasReservation(): boolean {
    return this.opaqueReservation || this.candidates.size > 0;
  }
  hasOpaqueReservation(): boolean {
    return this.opaqueReservation;
  }
  clearOpaqueReservation(): boolean {
    const changed = this.opaqueReservation;
    this.opaqueReservation = false;
    return changed;
  }
  protected reserveOpaqueReservation(): boolean {
    const changed = !this.opaqueReservation;
    this.opaqueReservation = true;
    return changed;
  }
  /** Cached, frozen membership snapshot. Entries are live readonly candidate views. */
  availableAcceptedQueuedCandidates(): readonly AcceptedQueuedCandidate[] {
    this.accepted ??= availableAcceptedQueuedSnapshot(this.candidates.values());
    return this.accepted;
  }
  unpublishedCandidates(): ReadonlySet<Candidate> {
    return this.unpublished;
  }
  /** Ignore stale candidate objects after replacement or closure. */
  setSubmitting(candidate: Candidate, value: boolean): void {
    const record = this.records.get(candidate.nativeKey);
    if (record === candidate) record.submitting = value;
  }
  markPendingSubmission(candidate: Candidate): void {
    const record = this.records.get(candidate.nativeKey);
    if (record !== candidate) return;
    record.hasPendingNativeSubmission = true;
    this.accepted = undefined;
  }
  protected accept(candidate: Mutable<QueuedCandidate>): boolean {
    if (candidate.accepted) return false;
    candidate.accepted = true;
    this.accepted = undefined;
    return true;
  }
  protected reconcileCallCandidates(call: QuestionCall): boolean {
    return this.authority.run(call.callId, (authority) => this.replaceCall(call, authority));
  }
  private replaceCall(call: QuestionCall, authority: object): boolean {
    const mutationEpoch = this.mutationEpoch;
    const accepted = candidateCallAccepted(call, this.candidates);
    const groups = candidateGroups(call);
    let changed = this.retireRemoved(call.callId, groups, authority, mutationEpoch);
    for (const group of groups) {
      if (!this.ownsCall(call.callId, authority, mutationEpoch)) return true;
      const existing = this.records.get(group.nativeKey);
      if (hasCandidateReservation(group.nativeKey, existing, this.budget, this.registry)) continue;
      if (existing && JSON.stringify(existing.questions) === JSON.stringify(group.questions)) {
        if (existing.queued && accepted) changed = this.accept(existing) || changed;
        continue;
      }
      const bytes = Buffer.byteLength(
        JSON.stringify([group.nativeKey, call.callId, group.questions]),
      );
      this.budget.replace(
        this.candidates.size + (existing ? 0 : 1),
        bytes - (existing?.bytes ?? 0),
      );
      const candidate: Mutable<Candidate> = createCandidate(group, call.callId, accepted, bytes);
      if (existing) {
        this.expectations.clear(existing);
        this.unpublished.delete(existing);
      }
      this.records.set(group.nativeKey, candidate);
      this.unpublished.add(candidate);
      this.accepted = undefined;
      changed = true;
      const previous = this.registry.find(group.nativeKey);
      if (previous) this.closeRequest(previous.id, "adapter_unavailable");
    }
    return changed;
  }
  private ownsCall(callId: string, authority: object, epoch: number): boolean {
    return this.mutationEpoch === epoch && this.authority.isCurrent(callId, authority);
  }
  private retireRemoved(
    callId: string,
    groups: readonly { readonly nativeKey: string }[],
    authority: object,
    epoch: number,
  ): boolean {
    let changed = false;
    const keys = new Set(groups.map((group) => group.nativeKey));
    for (const candidate of this.candidates.values()) {
      if (!this.ownsCall(callId, authority, epoch)) return true;
      const { nativeKey } = candidate;
      if (candidate.callId !== callId || keys.has(nativeKey)) continue;
      if (this.registry.hasStartedWriteBeyondOpening(this.registry.find(nativeKey))) continue;
      this.close(nativeKey, "adapter_unavailable");
      changed = true;
    }
    return changed;
  }
  publish(candidate: Candidate): void {
    this.batchNotifications(() => {
      if (!this.unpublished.has(candidate)) return;
      const record = this.records.get(candidate.nativeKey)!;
      record.published = publishCandidateRequest(this.registry, this.notifications, candidate);
      if (record.published) this.unpublished.delete(candidate);
    });
  }
  /** Tombstone even missing identities to prevent replay; false means no active candidate closed. */
  close(nativeKey: string, reason: CloseCause): boolean {
    return this.batchNotifications(() => this.closeCandidate(nativeKey, reason));
  }
  private closeCandidate(nativeKey: string, reason: CloseCause): boolean {
    if (this.disabled) return false;
    try {
      this.budget.retire(nativeKey);
    } catch {
      return this.disable();
    }
    const candidate = this.candidates.get(nativeKey);
    if (!candidate) return false;
    this.budget.replace(this.candidates.size, -candidate.bytes);
    this.expectations.clear(candidate);
    this.records.delete(nativeKey);
    this.unpublished.delete(candidate);
    this.accepted = undefined;
    const request = this.registry.find(nativeKey);
    if (request) this.closeRequest(request.id, reason);
    return true;
  }
  protected disable(): boolean {
    this.mutationEpoch += 1;
    this.disabled = true;
    this.reserveOpaqueReservation();
    const keys = [...this.candidates.keys()];
    for (const candidate of this.candidates.values()) this.expectations.clear(candidate);
    this.records.clear();
    this.unpublished.clear();
    this.accepted = undefined;
    this.budget.clear();
    finishCandidateDisable(this.registry, this.notifications, keys, this.onDisabled);
    return true;
  }
  private closeRequest(id: string, reason: CloseCause): void {
    this.notifications.capture(() => {
      if (reason === "adapter_unavailable") this.registry.closeForElwood(id, "unavailable");
      else this.registry.close(id, reason);
    });
  }
}

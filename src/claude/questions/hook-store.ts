/** Keep native question generations and pending caller outcomes in sync (PRD §5.10). */
import { randomUUID } from "node:crypto";
import { record } from "../../core/activity/meta.ts";
import type { QuestionNotificationErrors } from "../../core/questions/notification-errors.ts";
import type { QuestionRegistry } from "../../core/questions/registry.ts";
import type { ElwoodQuestionRequest, QuestionDefinition } from "../../core/questions/types.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { claudeIdentifier } from "../hooks/identifier.ts";
import type { ClaudeHookResult } from "../hooks/index.ts";
import { type Candidate, createCandidate } from "./candidate.ts";
import { bindQuestionHook, callerOwnsQuestion, type QuestionHookBinding } from "./hook-binding.ts";
import { QuestionHookBudget, questionHookBytes } from "./hook-budget.ts";
import { ClaudeQuestionPanels } from "./panels.ts";
import { ClaudeQuestionToolIndex } from "./tool-index.ts";
import { belongsToCurrentTurn, sameHookOwner } from "./turn-capture.ts";
import {
  type QuestionHookOwner,
  QuestionTurnHistory,
  type QuestionTurnSource,
} from "./turn-end.ts";

type HookKind = "PreToolUse" | "PermissionRequest" | "turn_end";
export class ClaudeQuestionHooks {
  readonly candidates = new Map<string, Candidate>();
  readonly toolIndex = new ClaudeQuestionToolIndex(this.candidates);
  readonly turns: QuestionTurnHistory;
  readonly panels: ClaudeQuestionPanels;
  private readonly budget = new QuestionHookBudget();
  private overflowEpoch: { readonly owner: QuestionHookOwner | undefined } | undefined;
  private readonly registry: QuestionRegistry;
  private readonly notifications: QuestionNotificationErrors;
  private readonly onOverflow: (() => void) | undefined;
  constructor(
    registry: QuestionRegistry,
    notifications: QuestionNotificationErrors,
    onOverflow?: () => void,
    turnSource?: QuestionTurnSource,
    terminal?: ElwoodTerminal,
  ) {
    this.panels = new ClaudeQuestionPanels(terminal);
    this.turns = new QuestionTurnHistory(turnSource);
    this.onOverflow = onOverflow;
    this.registry = registry;
    this.notifications = notifications;
  }

  get overflowed(): boolean {
    return this.overflowEpoch !== undefined;
  }
  overflow(owner?: QuestionHookOwner): void {
    if (this.overflowed) return;
    const completeOwner =
      owner && [...this.candidates.values()].every((candidate) => sameHookOwner(owner, candidate))
        ? owner
        : undefined;
    this.overflowEpoch = { owner: completeOwner };
    this.clearCandidates();
    this.onOverflow?.();
    this.notifications.capture(() => this.registry.clear("unavailable"));
  }
  reset(): void {
    this.clearCandidates();
    this.overflowEpoch = undefined;
  }
  noteOverflowOwner(owner: QuestionHookOwner): void {
    const epoch = this.overflowEpoch;
    if (!epoch) return;
    // A call arriving after the ending was captured belongs to a newer overflow epoch.
    const prior = epoch.owner;
    this.overflowEpoch = { owner: prior && sameHookOwner(prior, owner) ? prior : undefined };
  }
  captureOverflow(owns: (owner: QuestionHookOwner) => boolean): () => void {
    const epoch = this.overflowEpoch;
    const owned = epoch?.owner !== undefined && owns(epoch.owner);
    return () => {
      if (owned && this.overflowEpoch === epoch) this.reset();
    };
  }
  private clearCandidates(): void {
    for (const candidate of this.candidates.values()) this.toolIndex.retire(candidate);
    this.candidates.clear();
    this.panels.clear();
    this.budget.clear();
  }
  remove(candidate: Candidate): void {
    if (this.candidates.get(candidate.nativeKey) !== candidate) return;
    this.toolIndex.retire(candidate);
    this.candidates.delete(candidate.nativeKey);
    this.panels.remove(candidate);
    this.budget.release(candidate.retainedBytes);
  }
  beginHook(
    raw: unknown,
    lastNativeQuestions: readonly QuestionDefinition[] | undefined,
    register?: (binding: QuestionHookBinding) => void,
  ): QuestionHookBinding {
    return this.notifications.run(() => {
      const owner = this.turns.captureHookOwner(record(raw)["prompt_id"]);
      if (this.overflowed) {
        this.noteOverflowOwner(owner);
        return { targets: [] };
      }
      let previous: ElwoodQuestionRequest | undefined;
      const binding = bindQuestionHook(
        this.candidates.values(),
        raw,
        this.turns,
        register === undefined,
        (identity, questions, occupant) => {
          const { toolUseId, promptId, transcriptPath, oversizedPromptDigest } = identity;
          if (
            occupant &&
            (occupant.expectedAnswers !== undefined || this.registry.isRetired(occupant.nativeKey))
          ) {
            occupant.publishable = false;
            return undefined;
          }
          const nativeKey =
            occupant?.nativeKey ??
            (toolUseId && !this.candidates.has(toolUseId) ? toolUseId : randomUUID());
          previous = this.registry.find(nativeKey);
          if (occupant) this.budget.release(occupant.retainedBytes);
          const bytes = questionHookBytes(
            questions,
            toolUseId,
            promptId ?? oversizedPromptDigest,
            transcriptPath,
          );
          if (!this.budget.reserve(bytes)) {
            this.overflow(owner);
            return undefined;
          }
          if (occupant) {
            this.toolIndex.retire(occupant);
            this.panels.remove(occupant);
          }
          const candidate = createCandidate(nativeKey, questions, lastNativeQuestions, identity);
          candidate.retainedBytes = bytes;
          candidate.toolUseId = toolUseId;
          candidate.transcriptPath = transcriptPath;
          this.candidates.set(nativeKey, candidate);
          this.panels.add(candidate);
          return candidate;
        },
        (candidate, addedBytes) => {
          if (!this.budget.grow(addedBytes)) {
            this.overflow(owner);
            return false;
          }
          candidate.retainedBytes += addedBytes;
          return true;
        },
      );
      if (binding.targets.length === 1) this.turns.observeCandidate(binding.targets[0]!);
      // Close observers can synchronously render or resolve a caller hook.
      // Each original invocation reserves its bound targets until settleHook releases them.
      if (register) {
        for (const candidate of binding.targets) candidate.pendingHooks++;
        register(binding);
      }
      const replaced = previous;
      if (replaced)
        this.notifications.capture(() => this.registry.closeForElwood(replaced.id, "unavailable"));
      if (binding.created || !claudeIdentifier(record(raw)["tool_use_id"]))
        this.panels.retirePublishedRivals(binding, this.registry, this.notifications);
      return binding;
    });
  }
  settleHook(
    targets: readonly WeakRef<Candidate>[],
    result: ClaudeHookResult,
    hookKind: HookKind,
  ): void {
    this.notifications.run(() => {
      const ownership = { hasUniqueTarget: targets.length === 1, hookKind };
      for (const target of targets) {
        const candidate = target.deref();
        if (!candidate || this.candidates.get(candidate.nativeKey) !== candidate) continue;
        candidate.pendingHooks--;
        this.settleCandidate(candidate, result, ownership);
      }
    });
  }
  private settleCandidate(
    candidate: Candidate,
    result: ClaudeHookResult,
    { hasUniqueTarget, hookKind }: { hasUniqueTarget: boolean; hookKind: HookKind },
  ): void {
    if (hasUniqueTarget && callerOwnsQuestion(result, candidate)) {
      candidate.publishable = false;
      const request = this.registry.find(candidate.nativeKey);
      if (request) this.notifications.capture(() => this.registry.retireUnconfirmed(request.id));
      return;
    }
    if (hasUniqueTarget && hookKind === "PermissionRequest") candidate.confirmedByPermission = true;
    if (!candidate.publishable) return;
    const mayPublishEarly =
      hookKind !== "turn_end" && belongsToCurrentTurn(candidate, this.turns.activePromptId());
    this.panels.settleDecision(candidate, this.registry, this.notifications, mayPublishEarly);
  }
}

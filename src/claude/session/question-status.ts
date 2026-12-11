/** Project the lifecycle of an authenticated Claude question onto public status (PRD §5.10). */
import { runContained } from "../../core/contained.ts";
import type { QuestionRegistry } from "../../core/questions/registry.ts";
import type { ClaudeEventMap } from "../../core/types.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import type { AgentSessionBase } from "../../runtime/session/base.ts";
import type { StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import { cachedLiveSnapshot } from "../../terminal/cursor.ts";
import { hasTabbedClaudeQuestionChrome } from "../questions/screen.ts";
import type { QuestionHookOwner } from "../questions/turn-end.ts";

type StatusTarget = Pick<
  AgentSessionBase,
  | "status"
  | "terminal"
  | "submitEvidence"
  | "closing"
  | "inputBlocking"
  | "automationInputBlocking"
  | "permissionAttention"
>;

type QuestionBlock = {
  readonly requestId: string;
  readonly owner: QuestionHookOwner;
  clearance?: "ready" | "running";
};

export class ClaudeQuestionStatus {
  private readonly session: StatusTarget;
  private readonly emitter: Pick<TypedEmitter<ClaudeEventMap>, "observeErrors">;
  private readonly reportQuestionObserverFailure: () => void;
  private reportFrameObserverFailure?: () => void;
  private block: QuestionBlock | undefined;
  private readonly turnStarts = new WeakMap<object, () => void>();

  constructor(
    session: StatusTarget,
    registry: QuestionRegistry,
    ownerFor: (requestId: string) => QuestionHookOwner | undefined,
    emitter: Pick<TypedEmitter<ClaudeEventMap>, "observeErrors">,
    reportQuestionObserverFailure: () => void,
  ) {
    this.session = session;
    this.emitter = emitter;
    this.reportQuestionObserverFailure = reportQuestionObserverFailure;
    registry.onEvent((event) => {
      if (session.closing.signal.aborted) return;
      const block = this.block;
      if (event.phase === "raised") {
        const wasLive = session.status === "ready" || session.status === "running";
        const owner = ownerFor(event.request.id);
        // The native frame observer already owns tabbed prompts and their clearance.
        if (
          typeof owner?.promptId !== "string" ||
          owner.isSubmissionGenerationCurrent?.() === false ||
          !(wasLive || block) ||
          hasTabbedClaudeQuestionChrome(cachedLiveSnapshot(session.terminal).text)
        )
          return;
        this.block = { requestId: event.request.id, owner };
        if (wasLive) this.publish("blocking_prompt_shown", false, "frame");
      } else if (block?.requestId === event.request.id && event.reason === "answered") {
        // Keep public close notifications ahead of the resumed status.
        queueMicrotask(() => this.resume(block, block.owner.isSubmissionGenerationCurrent));
      }
    });
  }

  setFrameObserverFailureReporter(report: () => void): void {
    this.reportFrameObserverFailure = report;
  }

  captureTurnStart(event: object, isCurrent: () => boolean): void {
    const block = this.block;
    if (block) this.turnStarts.set(event, () => this.resume(block, isCurrent));
  }

  confirmTurnStart(event: object): void {
    const confirm = this.turnStarts.get(event);
    this.turnStarts.delete(event);
    confirm?.();
  }

  captureStop(owns: (owner: QuestionHookOwner) => boolean): (() => void) | undefined {
    const block = this.block;
    if (!(block && owns(block.owner))) return undefined;
    return () => {
      block.clearance ??= "ready";
    };
  }

  /** Preserve the question block until an identified turn event authorizes clearance. */
  clearance(kind: StatusEvidenceKind): "hold" | "ready" | "running" | undefined {
    const block = this.block;
    if (!block || (kind !== "hook_turn_ended" && kind !== "blocking_prompt_cleared"))
      return undefined;
    if (
      !block.clearance ||
      (block.clearance === "ready" && block.owner.isSubmissionGenerationCurrent?.() === false) ||
      this.independentBlockActive
    )
      return "hold";
    this.block = undefined;
    return block.clearance;
  }

  private get independentBlockActive(): boolean {
    const { inputBlocking, automationInputBlocking, permissionAttention } = this.session;
    return inputBlocking || automationInputBlocking || permissionAttention?.holdsInput === true;
  }

  private resume(block: QuestionBlock, isCurrent: (() => boolean) | undefined): void {
    if (this.block !== block || this.session.closing.signal.aborted || isCurrent?.() === false)
      return;
    block.clearance = "running";
    if (this.independentBlockActive) return;
    this.block = undefined;
    this.publish("blocking_prompt_cleared", true, "question");
  }

  private publish(
    kind: "blocking_prompt_shown" | "blocking_prompt_cleared",
    working: boolean,
    source: "frame" | "question",
  ): void {
    const report = () => {
      if (this.session.closing.signal.aborted) return;
      if (source === "frame") this.reportFrameObserverFailure?.();
      else this.reportQuestionObserverFailure();
    };
    runContained(() =>
      this.emitter.observeErrors(
        () => queueMicrotask(report),
        () => this.session.submitEvidence(kind, working),
        true,
      ),
    );
  }
}

/** Project the lifecycle of an authenticated Claude question onto public status (PRD §5.10). */
import { readQuestionFrame } from "../../../core/questions/input.ts";
import type { QuestionRegistry } from "../../../core/questions/registry.ts";
import type { FrameFactReader } from "../../../core/screen-facts.ts";
import type { ClaudeEventMap } from "../../../core/types.ts";
import type { TypedEmitter } from "../../../events/emitter.ts";
import type { AgentSessionBase } from "../../../runtime/session/base.ts";
import type { StatusEvidenceKind } from "../../../runtime/status-evidence.ts";
import {
  cachedLiveSnapshot,
  captureNativePaintGeneration,
  subscribeRender,
} from "../../../terminal/cursor.ts";
import { hasTabbedClaudeQuestionChrome, questionFrameHoldsInput } from "../../questions/screen.ts";
import type { QuestionHookOwner } from "../../questions/turn-end.ts";

type QuestionBlock = {
  readonly requestId: string;
  readonly owner: QuestionHookOwner;
  paintSinceInput: () => number | undefined;
  cancelled?: true;
  turnEnded?: true;
  canReturnToRunning?: true;
};

export class ClaudeQuestionStatus {
  private readonly session: AgentSessionBase;
  private readonly emitter: Pick<TypedEmitter<ClaudeEventMap>, "observeErrors">;
  private readonly reportQuestionObserverFailure: () => void;
  private readonly readFacts: FrameFactReader;
  private readonly isIdleComposer: (text: string) => boolean;
  private reportFrameObserverFailure?: () => void;
  private block: QuestionBlock | undefined;
  private readonly turnStarts = new WeakMap<object, () => void>();

  constructor(
    session: AgentSessionBase,
    registry: QuestionRegistry,
    ownerFor: (requestId: string) => QuestionHookOwner | undefined,
    emitter: Pick<TypedEmitter<ClaudeEventMap>, "observeErrors">,
    reportQuestionObserverFailure: () => void,
    readFacts: FrameFactReader,
    isIdleComposer: (text: string) => boolean,
  ) {
    this.session = session;
    this.emitter = emitter;
    this.reportQuestionObserverFailure = reportQuestionObserverFailure;
    this.readFacts = readFacts;
    this.isIdleComposer = isIdleComposer;
    registry.onEvent((event) => {
      if (session.closing.signal.aborted) return;
      const block = this.block;
      if (event.phase === "raised") {
        const wasLive = session.status === "ready" || session.status === "running";
        const owner = ownerFor(event.request.id);
        const canProject = wasLive || block !== undefined;
        const alreadyTrackedByScreen = hasTabbedClaudeQuestionChrome(
          cachedLiveSnapshot(session.terminal).text,
        );
        // The native frame observer already owns tabbed prompts and their clearance.
        if (
          typeof owner?.promptId !== "string" ||
          owner.isSubmissionGenerationCurrent?.() === false ||
          !canProject ||
          alreadyTrackedByScreen
        )
          return;
        const { promptId, isSubmissionGenerationCurrent } = owner;
        this.block = {
          requestId: event.request.id,
          owner: { promptId, isSubmissionGenerationCurrent },
          paintSinceInput: captureNativePaintGeneration(session.terminal),
        };
        if (wasLive) this.publish("blocking_prompt_shown", false, "frame");
      } else if (block?.requestId === event.request.id && event.reason === "answered") {
        // Keep public close notifications ahead of the resumed status.
        queueMicrotask(() => this.resume(block, block.owner.isSubmissionGenerationCurrent));
      } else if (block?.requestId === event.request.id && event.reason === "cancelled") {
        queueMicrotask(() => {
          block.cancelled = true;
          this.releaseCancelled(block);
        });
      }
    });
    const offRender = subscribeRender(session.terminal, () => this.releaseCancelled(this.block));
    session.closing.signal.addEventListener("abort", offRender, { once: true });
  }

  noteCallerInput(): void {
    // An idle composer painted before a raw successor's Enter cannot vouch for it.
    if (this.block)
      this.block.paintSinceInput = captureNativePaintGeneration(this.session.terminal);
  }

  setFrameObserverFailureReporter(report: () => void): void {
    this.reportFrameObserverFailure = report;
  }

  /** Match the original hook event through its caller decision. Only an accepted submit confirms. */
  captureTurnStart(event: object, isSubmissionGenerationCurrent: () => boolean): void {
    const block = this.block;
    if (block) this.turnStarts.set(event, () => this.resume(block, isSubmissionGenerationCurrent));
  }

  confirmTurnStart(event: object): void {
    const confirm = this.turnStarts.get(event);
    this.turnStarts.delete(event);
    confirm?.();
  }

  captureTurnEnd(owns: (owner: QuestionHookOwner) => boolean): (() => void) | undefined {
    const block = this.block;
    if (!(block && owns(block.owner))) return undefined;
    return () => {
      block.turnEnded = true;
    };
  }

  /** An identified closure or accepted successor authorizes clearance once independent prompts clear. */
  clearance(kind: StatusEvidenceKind): "hold" | "ready" | "running" | undefined {
    const block = this.block;
    if (!block || (kind !== "hook_turn_ended" && kind !== "blocking_prompt_cleared"))
      return undefined;
    const owningTurnEnded =
      block.turnEnded && block.owner.isSubmissionGenerationCurrent?.() !== false;
    const next = owningTurnEnded
      ? "ready"
      : block.canReturnToRunning
        ? "running"
        : this.cancelledStatus(block);
    if (!next || this.independentBlockActive) return "hold";
    this.block = undefined;
    return next;
  }

  private releaseCancelled(block: QuestionBlock | undefined): void {
    if (!block?.cancelled || this.block !== block || this.independentBlockActive) return;
    const next = this.cancelledStatus(block);
    if (!next) return;
    this.block = undefined;
    this.publish("blocking_prompt_cleared", next === "running", "question");
  }

  private cancelledStatus(block: QuestionBlock): "ready" | "running" | undefined {
    if (!block.cancelled || this.session.closing.signal.aborted) return undefined;
    const ownsCurrentGeneration = block.owner.isSubmissionGenerationCurrent?.() === true;
    const hasFreshNativePaint = block.paintSinceInput() !== undefined;
    if (!(ownsCurrentGeneration && hasFreshNativePaint)) return undefined;
    const { terminal } = this.session;
    const frame = readQuestionFrame(terminal);
    if (!frame || questionFrameHoldsInput(frame)) return undefined;
    const { facts } = this.readFacts({ text: frame.text, title: terminal.title });
    if (facts.blocking_prompt_visible) return undefined;
    if (facts.working_visible) return "running";
    return this.isIdleComposer(frame.text) || facts.interrupt_complete_visible
      ? "ready"
      : undefined;
  }

  private get independentBlockActive(): boolean {
    const { inputBlocking, automationInputBlocking, permissionAttention } = this.session;
    return inputBlocking || automationInputBlocking || permissionAttention?.holdsInput === true;
  }

  private resume(block: QuestionBlock, isCurrent: (() => boolean) | undefined): void {
    if (this.block !== block || this.session.closing.signal.aborted || isCurrent?.() === false)
      return;
    block.canReturnToRunning = true;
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
    try {
      this.emitter.observeErrors(
        () => queueMicrotask(report),
        () => this.session.submitEvidence(kind, working),
        true,
      );
    } catch {
      queueMicrotask(report);
    }
  }
}

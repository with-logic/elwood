/** Project published Claude questions onto public status (PRD §5.10). */
import { runContained } from "../../core/contained.ts";
import { readQuestionFrame } from "../../core/questions/input.ts";
import type { QuestionRegistry } from "../../core/questions/registry.ts";
import type { ElwoodQuestionEvent, QuestionCloseReason } from "../../core/questions/types.ts";
import type { FrameFactReader } from "../../core/screen-facts.ts";
import type { ClaudeEventMap } from "../../core/types.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import type { AgentSessionBase } from "../../runtime/session/base.ts";
import type { StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import { subscribeRender } from "../../terminal/cursor.ts";
import { questionFrameHoldsInput } from "../questions/screen.ts";

type QuestionStatusTarget = Pick<
  AgentSessionBase,
  | "status"
  | "submitEvidence"
  | "terminal"
  | "closing"
  | "inputBlocking"
  | "automationInputBlocking"
  | "permissionAttention"
>;

const closeHandling = {
  answered: "running",
  cancelled: "ready",
  unavailable: "observe_frame",
} satisfies Record<QuestionCloseReason, "ready" | "running" | "observe_frame">;

export class ClaudeQuestionStatus {
  private readonly session: QuestionStatusTarget;
  private readonly registry: QuestionRegistry;
  private readonly readFacts: FrameFactReader;
  private readonly isIdleComposer: (text: string) => boolean;
  private readonly emitter: Pick<TypedEmitter<ClaudeEventMap>, "observeErrors">;
  private readonly reportQuestionFailure: () => void;
  private hasProjectedQuestionBlock = false;
  private awaitingPaint = false;
  private reportFrameFailure?: () => void;

  constructor(
    session: QuestionStatusTarget,
    registry: QuestionRegistry,
    readFacts: FrameFactReader,
    isIdleComposer: (text: string) => boolean,
    emitter: Pick<TypedEmitter<ClaudeEventMap>, "observeErrors">,
    reportQuestionFailure: () => void,
  ) {
    this.session = session;
    this.registry = registry;
    this.readFacts = readFacts;
    this.isIdleComposer = isIdleComposer;
    this.emitter = emitter;
    this.reportQuestionFailure = reportQuestionFailure;
    registry.onEvent((event) => {
      if (session.closing.signal.aborted) return;
      if (event.phase === "raised") {
        this.awaitingPaint = false;
        if (session.status === "ready" || session.status === "running") {
          this.hasProjectedQuestionBlock = true;
          this.publish("blocking_prompt_shown", false, "frame");
        }
      } else if (this.hasProjectedQuestionBlock) {
        const closed: Extract<ElwoodQuestionEvent, { phase: "closed" }> = event;
        // Deliver the public question close before readiness, even if an observer throws.
        queueMicrotask(() => this.close(closed.reason, "question"));
      }
    });
    const offRender = subscribeRender(session.terminal, () => {
      if (this.awaitingPaint) this.close("unavailable", "frame");
    });
    session.closing.signal.addEventListener("abort", offRender, { once: true });
  }

  setObserverFailureReporter(report: () => void): void {
    this.reportFrameFailure = report;
  }

  /** Hold while the question may still be visible or another prompt is blocking.
   * `ready` asks the caller to submit clearance evidence. Ordinary clearance consumes the
   * projection and forwards the original evidence, including whether Claude is still working. */
  clearance(kind: StatusEvidenceKind): "hold" | "ready" | undefined {
    if (!this.hasProjectedQuestionBlock) return undefined;
    if (
      kind === "hook_turn_ended" &&
      !this.registry.hasPending() &&
      !this.independentStatusBlockActive
    ) {
      this.clear();
      return "ready";
    }
    if (
      kind !== "initial_ready" &&
      kind !== "rendered_turn_ended" &&
      kind !== "blocking_prompt_cleared"
    )
      return undefined;
    // The compact option caret can look like a composer. An unsettled frame cannot clear it.
    if (this.independentStatusBlockActive || this.questionMayBeVisible()) return "hold";
    this.clear();
    return kind === "blocking_prompt_cleared" ? undefined : "ready";
  }

  private get independentStatusBlockActive(): boolean {
    const { inputBlocking, automationInputBlocking, permissionAttention } = this.session;
    return inputBlocking || automationInputBlocking || permissionAttention?.holdsInput === true;
  }

  private questionMayBeVisible(): boolean {
    const frame = readQuestionFrame(this.session.terminal);
    return frame === undefined || questionFrameHoldsInput(frame);
  }

  private close(reason: QuestionCloseReason, source: "frame" | "question"): void {
    const sessionIsClosing = this.session.closing.signal.aborted;
    const hasAnswerableRequests = this.registry.list().length > 0;
    if (!this.hasProjectedQuestionBlock || sessionIsClosing || hasAnswerableRequests) return;
    const handling = closeHandling[reason];
    const status = handling === "observe_frame" ? this.readClearance() : handling;
    this.awaitingPaint = status === undefined;
    if (status === undefined || this.independentStatusBlockActive) return;
    this.clear();
    this.publish("blocking_prompt_cleared", status === "running", source);
  }

  private readClearance(): "ready" | "running" | undefined {
    const { terminal } = this.session;
    const frame = readQuestionFrame(terminal);
    if (!frame || questionFrameHoldsInput(frame)) return undefined;
    const { facts } = this.readFacts({ text: frame.text, title: terminal.title });
    if (facts.blocking_prompt_visible) return undefined;
    if (facts.working_visible) return "running";
    return facts.interrupt_complete_visible || this.isIdleComposer(frame.text)
      ? "ready"
      : undefined;
  }

  private clear(): void {
    this.hasProjectedQuestionBlock = false;
    this.awaitingPaint = false;
  }

  private publish(
    kind: "blocking_prompt_shown" | "blocking_prompt_cleared",
    working: boolean,
    source: "frame" | "question",
  ): void {
    const reportFailure = () => {
      if (this.session.closing.signal.aborted) return;
      if (source === "frame") this.reportFrameFailure?.();
      else this.reportQuestionFailure();
    };
    runContained(() =>
      this.emitter.observeErrors(
        () => queueMicrotask(reportFailure),
        () => this.session.submitEvidence(kind, working),
        true,
      ),
    );
  }
}

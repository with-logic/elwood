/** Project published Claude questions onto public status (PRD §5.10). */
import { readQuestionFrame } from "../../core/questions/input.ts";
import type { QuestionRegistry } from "../../core/questions/registry.ts";
import type { QuestionCloseReason } from "../../core/questions/types.ts";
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

export class ClaudeQuestionStatus {
  private readonly session: QuestionStatusTarget;
  private readonly registry: QuestionRegistry;
  private projected = false;
  private awaitingPaint = false;
  private reportObserverFailure?: () => void;

  constructor(session: QuestionStatusTarget, registry: QuestionRegistry) {
    this.session = session;
    this.registry = registry;
    registry.onEvent((event) => {
      if (session.closing.signal.aborted) return;
      if (event.phase === "raised") {
        this.awaitingPaint = false;
        if (session.status === "ready" || session.status === "running") {
          this.projected = true;
          this.publish("blocking_prompt_shown");
        }
      } else if (this.projected) {
        // Delayed public closure must be delivered before readiness, even if an observer throws.
        queueMicrotask(() => this.close(event.reason));
      }
    });
    const offRender = subscribeRender(session.terminal, () => {
      if (this.awaitingPaint) this.close("unavailable");
    });
    session.closing.signal.addEventListener("abort", offRender, { once: true });
  }

  setObserverFailureReporter(report: () => void): void {
    this.reportObserverFailure = report;
  }

  clearance(kind: StatusEvidenceKind): "hold" | "ready" | undefined {
    if (!this.projected) return undefined;
    if (kind === "hook_turn_ended" && !this.independentStatusBlockActive) {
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

  private close(reason: QuestionCloseReason): void {
    if (!this.projected || this.session.closing.signal.aborted || this.registry.list().length > 0)
      return;
    this.awaitingPaint = reason === "unavailable" && this.questionMayBeVisible();
    if (this.awaitingPaint || this.independentStatusBlockActive) return;
    this.clear();
    this.publish("blocking_prompt_cleared", reason === "answered");
  }

  private clear(): void {
    this.projected = false;
    this.awaitingPaint = false;
  }

  private publish(
    kind: "blocking_prompt_shown" | "blocking_prompt_cleared",
    working = false,
  ): void {
    try {
      this.session.submitEvidence(kind, working);
    } catch {
      this.reportObserverFailure?.();
    }
  }
}

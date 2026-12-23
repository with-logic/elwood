/** The rollout ends a Codex turn. A finished screen waits for it, then stands in (C-TURN-02). */
import { runContained, runEach } from "../../core/contained.ts";
import { confirmNativeBoundary } from "../../core/simple/native-boundary.ts";
import { outsideStopInput } from "../../core/stop-input.ts";
import {
  turnEndRecordLimitSeconds,
  turnEndUnrecordedWarning,
} from "../../core/warnings/turn-end-hold.ts";
import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../runtime/session/submission-ledger.ts";
import type { StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import { renderIsSettled } from "../../terminal/cursor.ts";
import type { CodexNativeTurns } from "./native-turns.ts";
import type { CodexPromptSession } from "./prompt-session.ts";
import type { RootTurn } from "./root-turn.ts";
import type { turnEvidence } from "./turn-evidence.ts";

type RenderedEndSession = Pick<
  CodexPromptSession,
  | "closing"
  | "elwoodSessionId"
  | "emitWarnings"
  | "scanTranscript"
  | "status"
  | "submitEvidence"
  | "terminal"
> & { readonly submissionLedger: SubmissionLedger };

/** One turn's finished screen. It outlives its timer, until the turn's end is reported. */
type FinishedScreen = {
  readonly root: RootTurn;
  /** Any later Enter replaces this, and a failed one restores it. */
  readonly enter: symbol;
  readonly timer: ReturnType<typeof setTimeout>;
  expired: boolean;
};

export class CodexRenderedEnd {
  private readonly session: RenderedEndSession;
  private readonly turns: CodexNativeTurns;
  private waiting: FinishedScreen | undefined;

  constructor(session: RenderedEndSession, turns: CodexNativeTurns) {
    this.session = session;
    this.turns = turns;
    session.closing.signal.addEventListener("abort", () => this.drop(), { once: true });
  }

  /** Why a finished screen may not end this turn yet. New work takes back an earlier one. */
  observe(
    kind: StatusEvidenceKind,
    { targetsRunning }: Pick<ReturnType<typeof turnEvidence>, "targetsRunning">,
    owner: SubmissionIdentity | undefined,
  ): string | undefined {
    // A caller's message can still be canceled before its Enter.
    if (targetsRunning && kind !== "caller_submitted") this.drop();
    if (kind !== "rendered_turn_ended" || !owner) return undefined;
    if (this.standsIn) return undefined;
    const hasRollout = this.scan();
    if (!this.session.submissionLedger.owns(owner)) return "a newer Codex submission owns the turn";
    const root = this.turns.resolveCompletionRoot();
    // A first turn starts before the rollout is attached, so only its submit hook reports it.
    const isReported = root?.verified || (root?.submitted && hasRollout);
    if (!isReported || root.ended) return undefined;
    if (!this.current()) this.wait(root);
    // A recorded end that is not settled yet has its own hold, with its own reason.
    return root.ending ? undefined : "waiting for Codex to record the turn's end";
  }

  /** The limit passed, so the screen decides, even over an end record not yet read in full. */
  get standsIn(): boolean {
    return this.current()?.expired === true;
  }

  /** The same bounded scan as Stop. False when no rollout is attached. */
  private scan(): boolean {
    let hasRollout = false;
    runContained(() => {
      hasRollout = this.session.scanTranscript();
    });
    return hasRollout;
  }

  private wait(root: RootTurn): void {
    const enter = this.session.submissionLedger.physicalEnterToken;
    const timer = outsideStopInput(() =>
      setTimeout(() => this.standIn(), turnEndRecordLimitSeconds * 1_000).unref(),
    );
    this.waiting = { root, enter, timer, expired: false };
  }

  private drop(): void {
    clearTimeout(this.waiting?.timer);
    this.waiting = undefined;
  }

  /** The finished screen, unless another Enter or turn came after it. */
  private current(): FinishedScreen | undefined {
    const { waiting } = this;
    if (!waiting) return undefined;
    const isCurrent =
      waiting.root === this.turns.resolveCompletionRoot() &&
      waiting.enter === this.session.submissionLedger.physicalEnterToken;
    if (!isCurrent) this.drop();
    return this.waiting;
  }

  /**
   * An interrupted `send()` settles only from a finished screen seen while `ready` and drawn in
   * full (C-API-48), so report it again once both hold. Every rollout scan retries this.
   */
  reportIfReady(): void {
    const { session } = this;
    if (session.status !== "ready" || !renderIsSettled(session.terminal) || !this.current()) return;
    this.drop();
    confirmNativeBoundary(session, { kind: "rendered" });
  }

  /** The limit passed. After one last look for the record, the screen ends the turn. */
  private standIn(): void {
    this.scan();
    const screen = this.current();
    if (!screen || screen.root.ended) return;
    screen.expired = true;
    const { session } = this;
    // A throwing listener must not escape the timer or skip a later step.
    runContained(() =>
      runEach(
        () => void session.submitEvidence("rendered_turn_ended"),
        () => {
          if (screen.root.ended)
            session.emitWarnings([turnEndUnrecordedWarning(session.elwoodSessionId)]);
        },
        () => this.reportIfReady(),
      ),
    );
  }
}

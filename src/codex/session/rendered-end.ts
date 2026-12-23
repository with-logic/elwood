/** The rollout ends a Codex turn. A finished screen waits for it, then stands in (C-TURN-02). */
import { runContained, runEach } from "../../core/contained.ts";
import { confirmNativeBoundary } from "../../core/simple/native-boundary.ts";
import { outsideStopInput } from "../../core/stop-input.ts";
import { turnEndUnrecordedWarning } from "../../core/warnings/turn-end-hold.ts";
import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../runtime/session/submission-ledger.ts";
import type { StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import type { CodexNativeTurns } from "./native-turns.ts";
import type { CodexPromptSession } from "./prompt-session.ts";
import type { RootTurn } from "./root-turn.ts";
import type { turnEvidence } from "./turn-evidence.ts";

/** How long a finished screen waits for the rollout to record the turn's end. */
export const turnEndRecordLimitMs = 5_000;

type RenderedEndSession = Pick<
  CodexPromptSession,
  "elwoodSessionId" | "status" | "scanTranscript" | "submitEvidence" | "emitWarnings"
> & { readonly submissionLedger: SubmissionLedger };

export class CodexRenderedEnd {
  private readonly session: RenderedEndSession;
  private readonly turns: CodexNativeTurns;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private expired = false;

  constructor(session: RenderedEndSession, turns: CodexNativeTurns) {
    this.session = session;
    this.turns = turns;
  }

  /** Why a finished screen may not end this turn yet. New work takes back an earlier one. */
  observe(
    kind: StatusEvidenceKind,
    { targetsRunning }: Pick<ReturnType<typeof turnEvidence>, "targetsRunning">,
    owner: SubmissionIdentity | undefined,
  ): string | undefined {
    if (targetsRunning) this.cancel();
    if (kind !== "rendered_turn_ended" || !owner) return undefined;
    let isReading = false;
    runContained(() => {
      isReading = this.session.scanTranscript(); // Same bounded scan as Stop.
    });
    if (!this.session.submissionLedger.owns(owner)) return "a newer Codex submission owns the turn";
    const root = this.openRoot();
    // A first turn starts before the rollout is attached, so only its submit hook reports it.
    if (!root || this.expired || !(root.verified || isReading)) return undefined;
    this.timer ??= outsideStopInput(() =>
      setTimeout(() => this.standIn(root), turnEndRecordLimitMs).unref(),
    );
    return "waiting for Codex to record the turn's end";
  }

  private cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** The turn ended natively during the wait: report the boundary its screen already showed. */
  endedNatively(): void {
    if (this.timer === undefined || this.session.status !== "ready") return;
    this.cancel();
    confirmNativeBoundary(this.session, { kind: "rendered" });
  }

  /** The turn whose start Codex reported, by rollout record or submit hook, and not its end. */
  private openRoot(): RootTurn | undefined {
    const root = this.turns.resolveCompletionRoot();
    return (root?.verified || root?.submitted) && !root.ended && !root.ending ? root : undefined;
  }

  /** No native end came, so the screen ends the turn it was holding. */
  private standIn(root: RootTurn): void {
    this.timer = undefined;
    const { session } = this;
    if (this.openRoot() !== root) return;
    this.expired = true;
    // A throwing listener must not escape the timer or skip the boundary.
    runContained(() =>
      runEach(
        () => {
          if (session.submitEvidence("rendered_turn_ended").to === "ready")
            session.emitWarnings([turnEndUnrecordedWarning(session.elwoodSessionId)]);
        },
        () => confirmNativeBoundary(session, { kind: "rendered" }),
      ),
    );
    this.expired = false;
  }
}

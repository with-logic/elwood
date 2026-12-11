/** Hold queued Codex messages until startup rollout evidence settles (C-API-42, C-CODEX-30). */
import { runContained } from "../../core/contained.ts";
import {
  type HookObservation,
  initialReadyObservationBoundary,
} from "../../core/hook-observation.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import { onCallerInput } from "../../runtime/session/session-input.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import { settledPtySnapshot } from "../../terminal/cursor.ts";
import { liveCodexClearance } from "../screen/live-clearance.ts";
import type { CodexStartupTurn } from "../transcript/fresh-turn.ts";
import type { CodexRolloutBoundary } from "../transcript/rollout-boundary.ts";
import { CodexPromptSession } from "./prompt-session.ts";
import { CodexStartupInput } from "./startup-input.ts";
import type { CodexEventMap } from "./types.ts";

export abstract class CodexInitialReadiness extends CodexPromptSession {
  protected abstract readonly emitter: TypedEmitter<CodexEventMap>;
  private hookReadyObservation: HookObservation | undefined;
  private onInitialReady: (() => void) | undefined;
  private startupHeld = false;
  private readonly rawStartupInput = new CodexStartupInput();
  private renderScan: { caughtUp: boolean } | undefined;
  private readonly idleComposer = liveCodexClearance(() => this.terminal);
  private readonly releaseRawInputObserver = this.observeCallerInput();

  private observeCallerInput(): () => void {
    const unsubscribe = onCallerInput(this.terminal, (input) =>
      this.rawStartupInput.observe(input, this.status === "blocked" || this.inputBlocking),
    );
    this.closing.signal.addEventListener("abort", unsubscribe, { once: true });
    return unsubscribe;
  }

  protected observeStartupPrefix(prefix: CodexStartupTurn | undefined): void {
    if (this.everReady || !prefix) return;
    this.startupHeld = prefix.state !== "clear" || this.rawStartupInput.pendingEnters > 0;
  }

  protected override noteVerifiedRootStart(physicalEnter: boolean): void {
    if (!(physicalEnter || this.everReady)) this.rawStartupInput.confirmRawStart();
  }

  protected readonly observeStartupBoundary = (boundary: CodexRolloutBoundary): void => {
    if (!this.everReady) this.observeVerifiedBoundary(boundary);
  };

  protected readonly observeStartupBoundaries = (
    boundaries: readonly CodexRolloutBoundary[],
  ): void => {
    for (const boundary of boundaries) this.observeStartupBoundary(boundary);
  };

  override settleVerifiedRollout(caughtUp: () => boolean): void {
    if (this.everReady) {
      super.settleVerifiedRollout(caughtUp);
      return;
    }
    if (!this.startupHeld) return;
    if (this.renderScan) this.renderScan.caughtUp = caughtUp();
    this.settleVerifiedEnd(
      caughtUp,
      () =>
        this.rawStartupInput.pendingEnters > 0 ||
        this.queuedInputBlocked() ||
        !settledPtySnapshot(this.terminal),
    );
    this.completeFromStartupComposer();
  }

  /** Also retry when the hook named an invalid path and no reader can poll. */
  retryStartupComposer(): void {
    if (!this.canUseStartupComposer()) return;
    runContained(() => {
      this.scanTranscript();
      this.completeFromStartupComposer();
    });
  }

  private completeFromStartupComposer(): void {
    if (!this.canUseStartupComposer()) return;
    this.startupHeld = false;
    this.completeInitialReady();
  }

  private canUseStartupComposer(): boolean {
    if (
      !this.startupHeld ||
      this.everReady ||
      this.submissionLedger.current ||
      this.submissionLedger.pendingEnter ||
      this.queuedInputBlocked() ||
      this.rawStartupInput.receivedInput
    )
      return false;
    const frame = settledPtySnapshot(this.terminal);
    return frame !== undefined && this.idleComposer(frame.text);
  }

  private renderSettlesStartup(): boolean {
    const owner = this.submissionLedger.pendingEnter ?? this.submissionLedger.current;
    if (this.renderScan) return false;
    const scan = { caughtUp: false };
    this.renderScan = scan;
    try {
      runContained(this.scanTranscript);
    } finally {
      this.renderScan = undefined;
    }
    return (
      (this.submissionLedger.pendingEnter ?? this.submissionLedger.current) === owner &&
      !this.hasUnconfirmedStartupEnter() &&
      (!owner || scan.caughtUp)
    );
  }

  private hasUnconfirmedStartupEnter(): boolean {
    return this.rawStartupInput.pendingEnters > (this.hasVerifiedRoot ? 0 : 1);
  }

  override submitEvidence(
    kind: StatusEvidenceKind,
    workingVisible = false,
    cause?: string,
  ): StatusDecision {
    if (this.startupHeld && !this.everReady) {
      if (kind === "initial_ready")
        return this.statusEngine.submit(kind, {
          holdReason: "the first Codex rollout has not settled",
        });
      if (kind === "blocking_prompt_cleared") return super.submitEvidence(kind, true, cause);
      if (
        (kind === "hook_turn_ended" && this.hasUnconfirmedStartupEnter()) ||
        (kind === "rendered_turn_ended" && !this.renderSettlesStartup())
      )
        return this.statusEngine.submit(kind, {
          holdReason: "the turn end has not settled the startup rollout",
        });
    }
    try {
      return super.submitEvidence(kind, workingVisible, cause);
    } finally {
      if (this.everReady) this.releaseRawInputObserver();
    }
  }

  completeInitialReady(): void {
    observeCodexInitialReady(
      this.emitter,
      this.elwoodSessionId,
      () => this.advanceInitialReady(),
      this.hookReadyObservation,
    );
  }

  setInitialReadyHook(fire: () => void): void {
    this.onInitialReady = fire;
  }

  markInitialReadyFromHook(observation: HookObservation): void {
    const previous = this.hookReadyObservation;
    this.hookReadyObservation = observation;
    try {
      this.onInitialReady?.();
    } finally {
      this.hookReadyObservation = previous;
    }
  }
}

export function observeCodexInitialReady(
  emitter: TypedEmitter<CodexEventMap>,
  elwoodSessionId: string,
  advance: () => void,
  hookObservation?: HookObservation,
): void {
  const observation = hookObservation ?? initialReadyObservationBoundary(emitter, elwoodSessionId);
  observation.runRejections("lifecycle", advance);
  if (!hookObservation) observation.report();
}

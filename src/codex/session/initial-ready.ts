/** Keep a terminal-submitted first Codex turn ahead of input queued for startup (§7A.3, C-CODEX-30). */
import {
  type HookObservation,
  initialReadyObservationBoundary,
} from "../../core/hook-observation.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import { ptyOutputPending, repaintPending } from "../../terminal/cursor.ts";
import type { CodexHookEventFor } from "../hooks/index.ts";
import { applyBoundary, type CodexStartupTurn } from "../transcript/fresh-turn.ts";
import type { CodexTranscriptWatcher } from "../transcript/index.ts";
import type { CodexRolloutBoundary } from "../transcript/turn-end.ts";
import { CodexPromptSession } from "./prompt-session.ts";
import { trackRawStartupEnters } from "./startup-enter.ts";
import type { CodexEventMap } from "./types.ts";

export abstract class CodexInitialReadiness extends CodexPromptSession {
  protected abstract readonly emitter: TypedEmitter<CodexEventMap>;
  protected abstract readonly transcriptWatcher: CodexTranscriptWatcher | undefined;
  protected abstract readonly unusedStartupComposer: () => boolean;

  private startupTurn: CodexStartupTurn | undefined;
  private readonly rawEnterGeneration = trackRawStartupEnters(
    this.terminal,
    this.closing.signal,
    () => !this.everReady && this.status !== "blocked",
  );
  private readonly startupRoots = new Set<string>();
  private pairedEnters = 0;
  private unambiguousEcho: string | undefined;

  private get unpairedEnters(): number {
    return this.rawEnterGeneration() + this.stopCompletion.submissionGeneration - this.pairedEnters;
  }

  private pairStartupRoot(turnId: string): boolean {
    if (this.startupRoots.has(turnId)) return false;
    this.startupRoots.add(turnId);
    if (this.unpairedEnters > 0) this.pairedEnters++;
    this.unambiguousEcho = undefined;
    return true;
  }

  private onInitialReady: (() => void) | undefined;
  private hookObservation: HookObservation | undefined;

  protected observeStartupPrefix(prefix: CodexStartupTurn | undefined): void {
    if (!prefix) return;
    for (const id of this.transcriptWatcher?.startupRootStarts ?? []) this.pairStartupRoot(id);
    if (
      prefix.state === "open" ||
      prefix.state === "hold" ||
      (prefix.state === "ended" && this.unpairedEnters)
    )
      this.startupTurn = prefix;
  }

  override observePromptSubmit(event: CodexHookEventFor<"UserPromptSubmit">): void {
    super.observePromptSubmit(event);
    if (
      !this.everReady &&
      this.startupTurn &&
      this.unpairedEnters === 1 &&
      this.acceptsRolloutSession(event.session_id) &&
      !this.startupRoots.has(event.turn_id)
    )
      this.unambiguousEcho = event.turn_id;
  }

  readonly observeStartupBoundary = (boundary: CodexRolloutBoundary): void => {
    if (!this.startupTurn || this.everReady) return;
    if (boundary.phase === "start" && !this.pairStartupRoot(boundary.turnId)) return;
    if (boundary.phase === "end" && this.isUnpairedEcho(boundary.turnId)) {
      this.pairStartupRoot(boundary.turnId);
      this.startupTurn = { state: "open", turnId: boundary.turnId };
    }
    this.startupTurn = applyBoundary(this.startupTurn, boundary);
  };

  private isUnpairedEcho(turnId: string): boolean {
    return this.unpairedEnters === 1 && turnId === this.unambiguousEcho;
  }

  readonly settleStartupScan = (): void => {
    if (this.everReady || this.closing.signal.aborted || this.status === "blocked") return;
    if (this.startupTurn?.state === "ended" && this.startupEvidenceSettled()) {
      this.advanceFrom("rollout_turn_ended");
    } else if (
      this.startupTurn?.state === "hold" &&
      this.unusedStartupComposer() &&
      this.startupEvidenceSettled()
    ) {
      this.startupTurn = { state: "clear" };
      this.completeInitialReady();
    }
  };

  private startupEvidenceSettled(): boolean {
    const terminalSettled = !(
      repaintPending(this.terminal) ||
      ptyOutputPending(this.terminal) ||
      this.terminal.renderFailed ||
      this.terminal.xterm.modes.synchronizedOutputMode
    );
    return (
      this.unpairedEnters === 0 && terminalSettled && !!this.transcriptWatcher?.startupCaughtUp()
    );
  }

  acceptsStartupStop(nativeSessionId: string, turnId: string): boolean {
    if (!this.startupTurn || this.everReady) return true;
    if (!this.acceptsRolloutSession(nativeSessionId)) return false;
    if (this.isUnpairedEcho(turnId)) return true;
    if (this.startupTurn.state === "hold") return this.unpairedEnters <= 1;
    return (
      this.unpairedEnters === 0 &&
      this.startupTurn.state !== "ended" &&
      (this.startupTurn.state !== "open" || this.startupTurn.turnId === turnId)
    );
  }

  override submitEvidence(
    kind: StatusEvidenceKind,
    workingVisible?: boolean,
    cause?: string,
  ): StatusDecision {
    if (this.startupTurn && !this.everReady) {
      const turnFinished =
        this.startupTurn.state === "clear" ||
        (this.startupTurn.state === "ended" && this.startupEvidenceSettled());
      if (kind === "initial_ready" && !turnFinished)
        return this.statusEngine.submit(kind, {
          holdReason: "startup turn evidence or queued terminal output has not settled",
        });
      if (kind === "blocking_prompt_cleared" && !turnFinished)
        return super.submitEvidence(kind, true, cause);
      if (
        kind === "rendered_turn_ended" &&
        this.unpairedEnters > (this.startupTurn.state === "hold" ? 1 : 0)
      )
        return this.statusEngine.submit(kind, {
          holdReason: "a newer Codex submission awaits its turn",
        });
      if (kind === "rendered_turn_ended" || kind === "hook_turn_ended")
        this.startupTurn = { state: "clear" };
    }
    const result = super.submitEvidence(kind, workingVisible, cause);
    if (this.everReady) this.startupRoots.clear();
    return result;
  }

  completeInitialReady(): void {
    this.advanceFrom("initial_ready");
  }

  private advanceFrom(kind: "initial_ready" | "rollout_turn_ended"): void {
    const observation =
      this.hookObservation ?? initialReadyObservationBoundary(this.emitter, this.elwoodSessionId);
    observation.runRejections("lifecycle", () => this.advanceInitialReady(kind));
    if (!this.hookObservation) observation.report();
  }

  setInitialReadyHook(fire: () => void): void {
    this.onInitialReady = fire;
  }
  markInitialReadyFromHook(observation: HookObservation): void {
    const previous = this.hookObservation;
    this.hookObservation = observation;
    try {
      this.onInitialReady?.();
    } finally {
      this.hookObservation = previous;
    }
  }
}

/**
 * What one bounded skip of a Codex update appearance needs and offers, whether Elwood
 * starts it or a host's answer does (PRD §5.5, §5.13; C-CODEX-12, C-CODEX-27, C-ATTN-13).
 */
import type { AnswerFailureCategory } from "../../core/dialogs/answer-failure.ts";
import type { AutomationWriteResult } from "../../core/startup/barrier.ts";
import type { StartupWriteCompletion } from "../../core/startup/write.ts";
import type { NumberedOption } from "../../core/terminal-options.ts";
import type { TrustClearance } from "../../core/trust/clearance.ts";
import type { CodexUpdatePromptTracker } from "./tracker.ts";

export type UpdateAutomationWrite = (
  input: string,
  perWrite: (frameText: string) => boolean,
) => void | Promise<void> | Promise<AutomationWriteResult>;

export type UpdateSkipRequest = {
  readonly option: string;
  readonly generation: number;
  readonly screenText: string;
  readonly tracker: CodexUpdatePromptTracker;
  readonly writeAutomation: UpdateAutomationWrite;
  readonly readFrame: (() => string) | undefined;
  readonly signal: AbortSignal;
  readonly clearance: TrustClearance;
  /** The session's input hold, which includes this attempt's own repaint hold. */
  readonly inputHeld: () => boolean;
  /** A host answer can record success only against a settled, owned native frame. */
  readonly confirms?: ((frame: string) => boolean) | undefined;
  /** A structured answer can retry identical text only after a new native paint. */
  readonly retrySameText?: (() => boolean) | undefined;
  /** The row to type on a settled frame, from its parsed choices when it has them. */
  readonly select: (
    frame: string,
    options: readonly NumberedOption[],
  ) => NumberedOption | undefined;
  readonly releaseLatch: () => void;
  /** A grace or answered bound expired with no frame to follow; the session reads its frame again. */
  readonly repaintExpired: () => void;
};

export type UpdateSkipAttempt = {
  readonly settled: Promise<StartupWriteCompletion>;
  readonly observeClearance: (frame: string) => void;
  /** Each frame before the input hold is classified. Only drawn frames count toward a retry. */
  readonly observeFrame: (frame: string, drawn: boolean) => void;
  /** Codex is repainting after this attempt's key: input stays held, and no dialog is reported. */
  readonly ownsRepaint: () => boolean;
  /** Whether a key of this attempt has reached the PTY. */
  readonly keyWritten: () => boolean;
  /** Raw caller input owns this appearance: no retry or pending write follows it. */
  readonly cancel: () => void;
};

/** Elwood's skip of an update appearance, as the startup outcome it reports. */
export type UpdateSkipOutcome = {
  readonly outcome: {
    readonly kind: "attempted";
    readonly prompt: "update";
    readonly input: string;
  };
  readonly settled: Promise<StartupWriteCompletion>;
};

/** What one frame meant for the update offer. */
export type CodexUpdateObservation = {
  readonly generation: number;
  /** The frame shows an appearance that needs the host's attention again. */
  readonly renewAttention: boolean;
  /** Elwood's skip, when this frame started one. */
  readonly outcome: UpdateSkipOutcome | undefined;
};

export type CodexUpdateAnswerFailure = Exclude<AnswerFailureCategory, "busy" | "terminal_exit">;

/** A host's answer: its one outcome, and how to end it before Codex takes the key. */
export type CodexUpdateAnswerAttempt = {
  readonly result: Promise<"answered" | CodexUpdateAnswerFailure>;
  readonly cancel: (category: CodexUpdateAnswerFailure) => void;
  readonly keyWritten: () => boolean;
};

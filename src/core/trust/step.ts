/**
 * The keys one trust answer writes, and what a retry of it may write (PRD §5.4,
 * C-TRUST-01). Kept apart from the attempt's lifecycle in `write.ts`.
 */
import { cursorSelection, type SelectableOption } from "../terminal-options.ts";

export const retryMs = 250;
export const observationMs = 20;

export type TrustStep = {
  /** The raw PTY keystrokes, not the printable answer summary activity reports. */
  readonly keys: string;
  /** The write confirms the answer (it carries Enter). */
  readonly confirm: boolean;
  readonly pollMs: number;
};

/**
 * A cursor answer never sends a relative arrow or a bare Enter (docs/cli-behavior.md).
 * Claude 2.1.310 remounts its dialog with the cursor back on "No, exit" once its input
 * guard settles, and a retried arrow can land after the first already moved; a bare
 * Enter decided from the earlier frame then confirms the decline. The absolute selection
 * lands on the same row however often it repeats, and Enter travels only in the same
 * write as it, once the rendered cursor sits on the requested choice.
 */
export function trustStep(option: SelectableOption): TrustStep {
  if (option.style === "numbered")
    return { keys: `${option.number}\r`, confirm: true, pollMs: retryMs };
  const select = cursorSelection(option);
  const confirm = option.offset === 0;
  return { keys: confirm ? `${select}\r` : select, confirm, pollMs: observationMs };
}

/**
 * Shared by every attempt at one gate, so a later attempt (after a rejected write, a lost
 * choice, or expiry) retries as after the gate's last write, never by typing a number
 * blind. Only another complete dialog replacing the gate makes its return a fresh one.
 */
export type TrustPhase = {
  /**
   * A confirming write was started, whatever its outcome: a rejected or abandoned write
   * may still have reached the CLI, so the gate's later numbered steps are retries.
   */
  confirmationWriteAttempted: boolean;
  /** A confirming write fulfilled. That is not clearance, which only a frame verifies. */
  confirmationWriteFulfilled: boolean;
  /**
   * Elwood's answer stands: its latest write to the gate confirmed and fulfilled, and the gate
   * has not been drawn again after leaving since. Any later write, or that return, suspends it
   * until a later confirming write fulfills (C-API-76).
   */
  answerStands: boolean;
  /** Counts writes and returns, so only the latest write's fulfilment can make an answer stand. */
  answerEpoch: number;
  /** Native draw evidence after a write. A resize reread alone cannot authorize a retry. */
  writeEvidence: "initial" | "drawn" | "awaiting_draw" | "reread";
  resizeGeneration: number;
};

/** The phase of a gate the CLI drew afresh: nothing written to it yet. */
export function freshPhase(): TrustPhase {
  return {
    confirmationWriteAttempted: false,
    confirmationWriteFulfilled: false,
    answerStands: false,
    answerEpoch: 0,
    writeEvidence: "initial",
    resizeGeneration: 0,
  };
}

/** A write is starting or the gate came back: no earlier answer stands; returns the new epoch. */
export function suspendAnswer(phase: TrustPhase): number {
  phase.answerStands = false;
  phase.answerEpoch += 1;
  return phase.answerEpoch;
}

/** A confirming write of `epoch` fulfilled: it stands unless a later write or return came first. */
export function confirmAnswer(phase: TrustPhase, epoch: number): void {
  phase.confirmationWriteFulfilled = true;
  if (phase.answerEpoch === epoch) phase.answerStands = true;
}

type SelectableNumberedOption = Extract<SelectableOption, { style: "numbered" }>;

/**
 * What a numbered answer's retry writes after its first write typed the number
 * (`trustStep`); `undefined` waits for the next rendered frame. A frame still showing
 * the gate does not prove the CLI ignored the answer: under load Codex 0.164 takes `1\r`
 * but paints its composer after the retry interval, and the same keys typed again submit
 * "1" as a user turn. Each adapter chooses its retry beside its clearance grammar
 * (C-TRUST-01).
 */
export type NumberedRetry = (
  option: SelectableNumberedOption,
  renderedSinceWrite: boolean,
) => TrustStep | undefined;

/**
 * The default: the number again, but only once a frame rendered from output received
 * after the last write still shows the gate. Claude needs this: its list remounts with
 * the caret on the decline, so a bare Enter could exit.
 */
export const retypeAfterRender: NumberedRetry = (option, renderedSinceWrite) =>
  renderedSinceWrite ? trustStep(option) : undefined;

/**
 * For a CLI whose gate confirms its highlighted option on Enter and whose empty composer
 * ignores a bare Enter: Enter alone while the rendered caret is on the affirmative, which
 * confirms the gate or does nothing; otherwise `retypeAfterRender`.
 */
export const enterWhileSelected: NumberedRetry = (option, renderedSinceWrite) =>
  option.selected === true
    ? { keys: "\r", confirm: true, pollMs: retryMs }
    : retypeAfterRender(option, renderedSinceWrite);

/** Validates structured native dialog answer options and their deadline (PRD §5.13). */
import { elwoodError } from "../errors.ts";
import { isRecord } from "../predicates.ts";
import type { ElwoodDialogAnswerOptions } from "./types.ts";

export function answerOptions(options: ElwoodDialogAnswerOptions | undefined) {
  try {
    if (options !== undefined && !isRecord(options)) throw new Error("invalid options");
    const providedTimeout = options?.timeoutMs;
    const timeoutMs = providedTimeout === undefined ? 12_000 : providedTimeout;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("invalid timeout");
    const signal = options?.signal;
    return { timeoutMs, signal: AbortSignal.any(signal === undefined ? [] : [signal]) };
  } catch {
    throw elwoodError("invalid_dialog_answer", "The native dialog answer options are invalid.");
  }
}

/**
 * Validates a caller's `readinessBackstopMs` before preflight or spawn: the initial-readiness
 * backstop falls that long after the first rendered frame (PRD §5.1, §5.3, §5.5, C-API-75).
 */
import { elwoodError } from "../../core/errors.ts";
import { initialDeadlineMs } from "./initial-ready.ts";

/** One hour: far inside the longest delay a Node timer keeps, about 24.8 days. */
const maxReadinessBackstopMs = 3_600_000;

/**
 * Accept an absent value or a whole number of milliseconds from the readiness deadline to one
 * hour; throw the adapter's typed error, with the value, otherwise. An untyped caller's
 * non-number is named by its type, since not every value converts to a string.
 */
export function validateReadinessBackstop(
  value: unknown,
  errorCode: "claude_invalid_readiness_backstop" | "codex_invalid_readiness_backstop",
): void {
  if (value === undefined) return;
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= initialDeadlineMs &&
    value <= maxReadinessBackstopMs
  )
    return;
  const shown = typeof value === "number" ? String(value) : `of type ${typeof value}`;
  throw elwoodError(
    errorCode,
    `Invalid readinessBackstopMs ${shown}: expected a whole number of milliseconds from ${initialDeadlineMs} to ${maxReadinessBackstopMs}.`,
    { readinessBackstopMs: value },
  );
}

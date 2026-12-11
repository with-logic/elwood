/**
 * Private provenance for automation that raw caller input revoked: a picker operation
 * (C-API-55, C-CODEX-14), staged turn input, composer cleanup, or a native question answer.
 */
import { elwoodError } from "../errors.ts";

const interventions = new WeakMap<Error, string>();

export function callerInputIntervention(input = ""): Error {
  const error = elwoodError(
    "model_automation_failed",
    "Raw input replaced the model picker operation.",
  );
  interventions.set(error, input);
  return error;
}

export function isCallerInputIntervention(reason: unknown): boolean {
  return reason instanceof Error && interventions.has(reason);
}

/** Private receipt evidence for the raw write that revoked composer ownership. */
export function interveningInput(reason: unknown): string | undefined {
  return reason instanceof Error ? interventions.get(reason) : undefined;
}

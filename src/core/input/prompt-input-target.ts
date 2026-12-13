/** Public input target validation and mapping for explicit prompt sends (C-API-78). */
import type { TextSubmissionKind } from "../control-queue/traits.ts";
import { type ElwoodError, elwoodError } from "../errors.ts";
import type { SendPromptOptions } from "../images/types.ts";
import type { PromptInputTarget } from "./input-target-policy.ts";

const promptKindByInputTarget = {
  verified: "prompt",
  force: "forced_prompt",
  unchecked: "unchecked_prompt",
} as const satisfies Record<PromptInputTarget, TextSubmissionKind>;

export function validatePromptTargetOptions(
  inputTarget: unknown,
  startupWaitMs?: number,
): ElwoodError | undefined {
  if (
    startupWaitMs !== undefined &&
    (inputTarget !== "unchecked" || !Number.isSafeInteger(startupWaitMs) || startupWaitMs < 0)
  )
    return elwoodError(
      "invalid_input_target",
      'startupWaitMs requires inputTarget "unchecked" and a nonnegative safe integer.',
    );
  if (
    inputTarget === undefined ||
    (typeof inputTarget === "string" && Object.hasOwn(promptKindByInputTarget, inputTarget))
  )
    return undefined;
  return elwoodError(
    "invalid_input_target",
    'inputTarget must be "verified", "force", or "unchecked".',
  );
}

export function effectivePromptTarget(target: PromptInputTarget | undefined, everReady: boolean) {
  return everReady ? (target ?? "verified") : "verified";
}

type PromptSubmissionResolution =
  | { readonly kind: TextSubmissionKind; readonly startupWaitMs?: never }
  | { readonly kind: "unchecked_prompt"; readonly startupWaitMs: number }
  | { readonly error: ElwoodError };

export function resolvePromptSubmission(
  options: SendPromptOptions | undefined,
  everReady: boolean,
): PromptSubmissionResolution {
  const target = options?.inputTarget;
  const startupWaitMs = options?.startupWaitMs;
  const error = validatePromptTargetOptions(target, startupWaitMs);
  if (error) return { error };
  if (startupWaitMs !== undefined) return { kind: "unchecked_prompt", startupWaitMs };
  return { kind: promptKindByInputTarget[effectivePromptTarget(target, everReady)] };
}

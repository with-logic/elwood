/** Public input target validation and mapping for explicit prompt sends (C-API-78). */
import type { TextSubmissionKind } from "../control-queue/traits.ts";
import { type ElwoodError, elwoodError } from "../errors.ts";
import type { PromptInputTarget } from "./input-target-policy.ts";

const promptKindByInputTarget = {
  verified: "prompt",
  force: "forced_prompt",
  unchecked: "unchecked_prompt",
} as const satisfies Record<PromptInputTarget, TextSubmissionKind>;

export function invalidPromptInputTarget(inputTarget: unknown): ElwoodError | undefined {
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
  | { readonly kind: TextSubmissionKind }
  | { readonly error: ElwoodError };

export function resolvePromptTarget(
  target: PromptInputTarget | undefined,
  everReady: boolean,
): PromptSubmissionResolution {
  const error = invalidPromptInputTarget(target);
  return error
    ? { error }
    : { kind: promptKindByInputTarget[effectivePromptTarget(target, everReady)] };
}

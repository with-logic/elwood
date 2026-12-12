/** Public input target validation and mapping for explicit prompt sends (C-API-78). */
import type { TextSubmissionKind } from "../control-queue/traits.ts";
import { type ElwoodError, elwoodError } from "../errors.ts";
import type { PromptInputTarget } from "../images/types.ts";

const promptKindByInputTarget = {
  verified: "prompt",
  force: "forced_prompt",
} as const satisfies Record<PromptInputTarget, TextSubmissionKind>;

export function invalidPromptInputTarget(inputTarget: unknown): ElwoodError | undefined {
  if (
    inputTarget === undefined ||
    (typeof inputTarget === "string" && Object.hasOwn(promptKindByInputTarget, inputTarget))
  )
    return undefined;
  return elwoodError("invalid_input_target", 'inputTarget must be "verified" or "force".');
}

export function promptSubmissionKind(
  inputTarget: PromptInputTarget | undefined,
  everReady: boolean,
) {
  return (
    invalidPromptInputTarget(inputTarget) ??
    promptKindByInputTarget[everReady ? (inputTarget ?? "verified") : "verified"]
  );
}

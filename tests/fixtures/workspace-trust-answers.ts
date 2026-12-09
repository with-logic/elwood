/**
 * A `WorkspaceTrustAnswers` over a fake folder trust prompt with one choice, whose writes,
 * re-reads, reconciliation, acceptance and release the tests observe (PRD §5.3, C-ATTN-07,
 * C-API-76).
 */
import { vi } from "vitest";
import type { AnswerFailureCategory } from "../../src/core/dialogs/answer-failure.ts";
import { WorkspaceTrustAnswers } from "../../src/core/dialogs/trust-answer/index.ts";
import type { WorkspaceTrustOutcome } from "../../src/core/dialogs/trust-answer/io.ts";
import type { SelectableOption } from "../../src/core/terminal-options.ts";

/** `confirm`: whether the choice's keys confirm it; `outcome`: what the choice means. */
export function trustAnswers({
  confirm = true,
  outcome = "affirmative",
}: {
  readonly confirm?: boolean;
  readonly outcome?: WorkspaceTrustOutcome;
} = {}) {
  const row = { style: "numbered", number: "1", selected: true, label: "Trust" } as const;
  const frame = {};
  const currentRequest = vi.fn(() => ({
    gateIdentity: "folder",
    choices: [{ id: "choice", choiceIndex: 0, outcome }] as const,
    request: { id: "request" },
  }));
  const readChoice = vi.fn<() => { frame: object; option: SelectableOption } | undefined>(() => ({
    frame,
    option: row,
  }));
  const write = vi.fn<(keys: string) => Promise<void>>().mockResolvedValue(undefined);
  const relinquish = vi.fn();
  const reconcile = vi.fn();
  const accepted = vi.fn();
  const answers = new WorkspaceTrustAnswers({
    currentRequest,
    readChoice(_gate, _index, _requestId, _previousFrame, finish) {
      const choice = readChoice();
      finish(choice && { ...choice, claim: () => true });
    },
    step: () => ({ keys: "\r", confirm }),
    write,
    reconcileDialogEvidence: reconcile,
    accepted,
    relinquish,
  });
  return { answers, write, readChoice, relinquish, reconcile, accepted };
}

/** The rejection of an answer that failed for `category`. */
export const failed = (category: AnswerFailureCategory) => ({
  code: "dialog_answer_failed",
  details: { category },
});

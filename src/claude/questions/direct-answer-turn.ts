/** Keep an answered Claude turn's input ownership after its question tool closes (PRD §5.10). */
import { record } from "../../core/activity/meta.ts";
import type { ClaudeHookResult } from "../hooks/index.ts";
import { isQuestions } from "../validate/tool-values.ts";
import type { Candidate } from "./candidate.ts";
import { matchesNativeQuestions } from "./correlation.ts";
import type { captureQuestionTurn } from "./turn-capture.ts";
import type { QuestionHookOwner } from "./turn-end.ts";

type Owner = QuestionHookOwner & {
  readonly isSubmissionGenerationCurrent: () => boolean;
  readonly call: WeakRef<Candidate>;
};

export class DirectAnswerTurn {
  private owner: Owner | undefined;

  /** Denials, rewrites and direct answers withdraw automation. Only a main-hook answer holds parent input. */
  callerOwnsQuestion(candidate: Candidate, result: ClaudeHookResult, mainHook: boolean): boolean {
    const decision = record(result);
    if (decision["permissionDecision"] === "deny" || decision["behavior"] === "deny") return true;
    const update = record(decision["updatedInput"]);
    if (Object.keys(record(update["answers"])).length > 0) {
      if (mainHook) this.remember(candidate);
      return true;
    }
    const rewritten = update["questions"];
    return (
      rewritten !== undefined &&
      !(isQuestions(rewritten) && matchesNativeQuestions(rewritten, candidate.questions))
    );
  }

  private remember(candidate: Candidate): void {
    // A late caller decision cannot start a hold for a superseded turn.
    if (!candidate.isSubmissionGenerationCurrent?.()) return;
    this.owner = {
      promptId: candidate.promptId,
      isSubmissionGenerationCurrent: candidate.isSubmissionGenerationCurrent,
      call: new WeakRef(candidate),
    };
  }

  get holdsInput(): boolean {
    return this.owner?.isSubmissionGenerationCurrent() === true;
  }

  clear(): void {
    this.owner = undefined;
  }

  /** Also cover a captured question whose caller answers while the ending is in flight. */
  captureEnd(
    ending: Pick<ReturnType<typeof captureQuestionTurn>, "owns" | "ownsHookOwner">,
  ): () => (() => boolean) | undefined {
    const captured = this.owner;
    return () => {
      const owner = this.owner;
      if (!(owner && ending.ownsHookOwner(owner))) return undefined;
      if (owner !== captured) {
        const call = owner.call.deref();
        if (!(call && ending.owns(call))) return undefined;
      }
      this.clear();
      return owner.isSubmissionGenerationCurrent;
    };
  }
}

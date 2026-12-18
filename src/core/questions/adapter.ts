/** Private provider interface for guarded native questions (PRD §4). */
import type { ElwoodActivityEvent } from "../activity/index.ts";
import type { QuestionFrame, QuestionIo } from "./io.ts";
import type { ElwoodQuestionRequest } from "./types.ts";
import type { ValidatedQuestionAnswer } from "./validate.ts";

export type { QuestionFrame, QuestionIo } from "./io.ts";

/** Settle a fresh native outcome. A composer returns the opener key for retirement. */
export type SettleOpening = (evidence: "menu" | "composer") => string | undefined;

export interface QuestionAdapter {
  /** True only when native question state changed and needs the current frame. */
  observe(event: ElwoodActivityEvent): boolean;
  render(frame: QuestionFrame, settleOpening?: SettleOpening): void;
  blocksInput(): boolean;
  /** Entry i answers request.questions[i], using indexes into that question's ordered options. */
  answer(
    request: ElwoodQuestionRequest,
    answersInRequestQuestionOrder: readonly ValidatedQuestionAnswer[],
    io: QuestionIo,
  ): Promise<void>;
}

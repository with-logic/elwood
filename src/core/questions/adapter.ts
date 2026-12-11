/** Private provider interface for guarded native questions (PRD §4). */
import type { ElwoodActivityEvent } from "../activity/index.ts";
import type { QuestionFrame, QuestionIo } from "./io.ts";
import type { ElwoodQuestionRequest } from "./types.ts";
import type { ValidatedQuestionAnswer } from "./validate.ts";

export type { QuestionFrame, QuestionIo } from "./io.ts";

export interface QuestionAdapter {
  /** True only when native question state changed and needs the current frame. */
  observe(event: ElwoodActivityEvent): boolean;
  /** Whether the activity source handles plain observer errors after the frame is refreshed. */
  propagatesObservationError?(event: ElwoodActivityEvent): boolean;
  render(frame: QuestionFrame): void;
  blocksInput(): boolean;
  /** Entry i answers request.questions[i], using indexes into that question's ordered options. */
  answer(
    request: ElwoodQuestionRequest,
    answersInRequestQuestionOrder: readonly ValidatedQuestionAnswer[],
    io: QuestionIo,
  ): Promise<void>;
}

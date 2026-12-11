/** Bound retained Claude question-hook metadata and unresolved decisions (PRD §5.10). */
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";

// Match the existing per-session question metadata and pending-entry limits used for Codex.
export const questionHookByteLimit = 1024 * 1024;
export const questionHookEntryLimit = 256;

// Fixed allowances account for the candidate and its index entry, each question and its
// options array, and each option record. String fields are charged separately by length.
const candidateRecordBytes = 256;
const questionRecordBytes = 128;
const optionRecordBytes = 64;
export const bytesPerCodeUnit = 2;

/** One question with two options and 20 UTF-16 code units across all fields costs
 * 256 + 128 + 2 × 64 + 20 × 2 = 552 estimated bytes.
 */
export function questionHookBytes(
  questions: AskUserQuestionInput["questions"],
  toolUseId?: string,
  promptId?: string,
  transcriptPath?: string,
): number {
  let bytes =
    candidateRecordBytes +
    bytesPerCodeUnit *
      ((toolUseId?.length ?? 0) + (promptId?.length ?? 0) + (transcriptPath?.length ?? 0));
  for (const question of questions) {
    bytes +=
      questionRecordBytes + bytesPerCodeUnit * (question.header.length + question.question.length);
    // Charge the structure up front so even a huge array of empty options is bounded.
    bytes += optionRecordBytes * question.options.length;
    if (bytes > questionHookByteLimit) return bytes;
    for (const option of question.options) {
      bytes += bytesPerCodeUnit * (option.label.length + (option.description?.length ?? 0));
      if (bytes > questionHookByteLimit) return bytes;
    }
  }
  return bytes;
}

export class QuestionHookBudget {
  private count = 0;
  private bytes = 0;

  grow(bytes: number): boolean {
    if (this.bytes + bytes > questionHookByteLimit) return false;
    this.bytes += bytes;
    return true;
  }

  reserve(bytes: number): boolean {
    if (this.count >= questionHookEntryLimit || !this.grow(bytes)) return false;
    this.count++;
    return true;
  }

  release(bytes: number): void {
    this.count--;
    this.bytes -= bytes;
  }

  clear(): void {
    this.count = 0;
    this.bytes = 0;
  }
}

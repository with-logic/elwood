/** Bounded ownership evidence for Claude question results (PRD §5.10, C-QUESTION-03). */
import { digestPrompt } from "../../core/input/prompt-digest.ts";
import { claudePromptId, claudePromptIdsCompatible } from "../hooks/prompt-id.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import type { Candidate } from "./candidate.ts";
import { matchesNativeQuestions, matchesResultPrompt, questionIdentity } from "./correlation.ts";

const maxRetiredCalls = 1_024;
const maxIdCodeUnits = 1_024;
type PriorCall = { readonly promptId: string | undefined; readonly definitionDigest: string };

// Four hex digits select one of 65,536 single-bit history markers.
const bucketHexDigits = 4;
const markerBytes = 16 ** bucketHexDigits / 8;

function definitionDigest(candidate: Candidate): string {
  return digestPrompt(questionIdentity(candidate.questions));
}

export class ClaudeQuestionToolIndex {
  private readonly calls: ReadonlyMap<string, Candidate>;
  private readonly retired = new Map<string, PriorCall[]>();
  // A set bit means this ID may have omitted history. Collisions conservatively retain a question.
  private omitted: Uint8Array | undefined;
  private retiredCount = 0;

  constructor(calls: ReadonlyMap<string, Candidate>) {
    this.calls = calls;
  }

  private bucket(toolId: string): number {
    return Number.parseInt(digestPrompt(toolId).slice(0, bucketHexDigits), 16);
  }
  private omit(toolId: string): void {
    const bit = this.bucket(toolId);
    this.omitted ??= new Uint8Array(markerBytes);
    this.omitted[bit >>> 3]! |= 1 << (bit & 7);
  }

  retire(candidate: Candidate): void {
    const { toolUseId, promptId } = candidate;
    if (toolUseId === undefined) return;
    if (toolUseId.length > maxIdCodeUnits || promptId === null) {
      this.omit(toolUseId);
      return;
    }
    const previous = this.retired.get(toolUseId) ?? [];
    const digest = definitionDigest(candidate);
    if (previous.some((p) => p.promptId === promptId && p.definitionDigest === digest)) return;
    if (this.retiredCount === maxRetiredCalls) {
      for (const id of this.retired.keys()) this.omit(id);
      this.retired.clear();
      this.retiredCount = 0;
    }
    const calls = this.retired.get(toolUseId) ?? [];
    calls.push({ promptId, definitionDigest: digest });
    this.retired.set(toolUseId, calls);
    this.retiredCount++;
  }

  /** Only an exact completion hook can distinguish owners by their question definitions. */
  find(
    toolUseId: string,
    nativePromptId: unknown,
    questions?: AskUserQuestionInput["questions"],
  ): Candidate | undefined {
    const turn = claudePromptId(nativePromptId);
    const compatibleLive = [...this.calls.values()].filter(
      (candidate) =>
        candidate.toolUseId === toolUseId && matchesResultPrompt(candidate, turn, true),
    );
    const owners =
      compatibleLive.length > 1 && questions
        ? compatibleLive.filter((candidate) =>
            matchesNativeQuestions(questions, candidate.questions),
          )
        : compatibleLive;
    if (owners.length !== 1) return undefined;
    const match = owners[0]!;
    if (this.omitted) {
      const bit = this.bucket(toolUseId);
      if (this.omitted[bit >>> 3]! & (1 << (bit & 7))) return undefined;
    }
    const previous = this.retired.get(toolUseId);
    if (!previous) return match;
    const compatible = previous.filter((p) => claudePromptIdsCompatible(turn, p.promptId));
    // The live candidate already matched the result's prompt (including by digest).
    // An unidentified candidate cannot disambiguate a previously used tool ID.
    if (compatible.length === 0 && match.promptId !== undefined) return match;
    if (!(questions && matchesNativeQuestions(questions, match.questions))) return undefined;
    const digest = definitionDigest(match);
    return compatible.some((p) => p.definitionDigest === digest) ? undefined : match;
  }
}

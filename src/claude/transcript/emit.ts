/**
 * Parses committed transcript lines into activity events, surfacing drops live.
 * Implements PRD §5.4 (C-CLAUDE-15): only committed, parseable records become
 * activity; a malformed line or a discarded over-length record is surfaced as one
 * live drop warning, never emitted as activity.
 */

import { optional } from "../../core/optional.ts";
import type { ClaudeTokenUsage } from "../../core/stats/types.ts";
import type { TranscriptCursor } from "./cursor.ts";
import type { DropReporter } from "./drops.ts";
import {
  type ClaudeDirectRecordSummary,
  claudeFinalReplyIndex,
  summarizeClaudeRecord,
} from "./summary.ts";
import { TaskPromptOrigins } from "./task-prompt-origins.ts";
import { ClaudeTranscriptTurns } from "./turn-identity.ts";
import { claudeTokenUsage } from "./usage.ts";
import { claudeUsageLimitWarning } from "./usage-limit.ts";
import type { RecoveredUserPrompt } from "./user-prompt-types.ts";
import { ClaudeUserPrompts } from "./user-prompts.ts";
import type { TranscriptWatcherOptions } from "./watcher-config.ts";

type LineProof = { readonly task: boolean; readonly record: boolean };
type LineSource = "history" | "rewind" | "forward";

type ClaudeTranscriptFields = {
  readonly elwoodSessionId: string;
  readonly path: string;
  readonly item: unknown;
  readonly turnId?: string;
};

type ClaudeRecoveredPromptEvent = RecoveredUserPrompt & {
  readonly elwoodSessionId: string;
  readonly recovered: true;
  readonly item?: never;
  readonly tokenUsage?: never;
};

type ClaudeDirectEvent = ClaudeTranscriptFields & {
  readonly recovered?: never;
} & (
    | {
        readonly summary: Extract<
          ClaudeDirectRecordSummary,
          { readonly kind: "assistant_message" }
        >;
        readonly tokenUsage?: ClaudeTokenUsage;
        readonly final: true;
      }
    | {
        readonly summary: ClaudeDirectRecordSummary;
        readonly tokenUsage?: ClaudeTokenUsage;
        readonly final?: never;
      }
    | {
        readonly summary: { readonly kind: "other"; readonly label: "token_usage" };
        readonly tokenUsage: ClaudeTokenUsage;
        readonly final?: never;
      }
  );

export type ClaudeTranscriptEvent = ClaudeDirectEvent | ClaudeRecoveredPromptEvent;

/** Turns raw transcript text into parsed activity events for one watcher. */
export class LineEmitter {
  readonly turns = new ClaudeTranscriptTurns();
  readonly subagentPaths = new Set<string>();
  readonly userPrompts: ClaudeUserPrompts;
  readonly taskPrompts = new TaskPromptOrigins();
  private readonly elwoodSessionId: string;
  private readonly emit: (event: ClaudeTranscriptEvent) => void;
  private readonly drops: DropReporter;
  private readonly watcherOptions: Pick<TranscriptWatcherOptions, "onUsageLimit" | "onLiveRecord">;
  constructor(
    id: string,
    emit: (event: ClaudeTranscriptEvent) => void,
    drops: DropReporter,
    watcherOptions: Pick<TranscriptWatcherOptions, "onUsageLimit" | "onLiveRecord"> = {},
  ) {
    this.watcherOptions = watcherOptions;
    this.elwoodSessionId = id;
    this.emit = emit;
    this.drops = drops;
    this.userPrompts = new ClaudeUserPrompts((prompt) =>
      emit({ ...prompt, elwoodSessionId: id, recovered: true }),
    );
  }

  forget(path: string): void {
    this.turns.forget(path);
    this.userPrompts.forget(path);
    this.taskPrompts.flush(path);
    this.subagentPaths.delete(path);
  }

  /** Emit complete lines from `text`; a cursor retains any trailing partial line. */
  emitLines(path: string, text: string, cursor?: TranscriptCursor): void {
    if (text.length === 0) return;
    if (!cursor) {
      // A backward baseline tail cannot supply live prompt or usage-limit evidence.
      for (const line of text.split(/\r?\n/)) this.publishLine(path, line, "history");
      return;
    }
    const { lines, startedOversizedDrop, startsWithUnverifiedBytes } =
      cursor.takeObservedLines(text);
    // An over-length un-terminated record was discarded, not emitted: surface one
    // live drop warning so the truncation is visible rather than silent (§5.4).
    if (startedOversizedDrop) this.drops.drop(path, "oversized");
    const source = this.liveSource(path, cursor);
    const hasTaskProof = cursor.lastReadHasTaskProof;
    if (!hasTaskProof) this.taskPrompts.flush(path);
    for (const [index, line] of lines.entries()) {
      const liveRecord = hasTaskProof && (index > 0 || !startsWithUnverifiedBytes);
      this.publishLine(path, line, source, { task: hasTaskProof, record: liveRecord });
    }
  }

  /** Emit one line taken as complete (a transcript's last, un-terminated record at its end). */
  emitLine(path: string, line: string, cursor?: TranscriptCursor): void {
    const proof = { task: false, record: cursor?.pendingRecordVerified === true };
    this.publishLine(path, line, this.liveSource(path, cursor), proof);
  }

  /** A replayed prefix can repeat old delivery records, so no queued message stays pending. */
  private liveSource(path: string, cursor: TranscriptCursor | undefined): LineSource {
    if (!cursor?.lastReadWasReplay) return "forward";
    this.userPrompts.forgetQueued();
    this.taskPrompts.flush(path);
    return "rewind";
  }

  private publishLine(
    path: string,
    line: string,
    source: LineSource,
    proof: LineProof = { task: false, record: false },
  ): void {
    if (!line.trim()) return;
    const item = parseLine(line);
    if (item === undefined) {
      this.drops.record(path);
      return;
    }
    const turnId = this.turns.observe(path, item);
    if (this.turns.correlationDisabled) this.userPrompts.clearUnpaired();
    const base = {
      elwoodSessionId: this.elwoodSessionId,
      path,
      item,
      ...optional(turnId, "turnId"),
    };
    const subagent = this.subagentPaths.has(path);
    const liveMainConversation = source === "forward" && !subagent;
    if (liveMainConversation) this.observeMainRecord(base, proof);
    if (source !== "history") this.userPrompts.observeForwardRecord(path, turnId, item);
    const summaries = summarizeClaudeRecord(item);
    const tokenUsage = claudeTokenUsage(item);
    if (summaries.length === 0) {
      if (tokenUsage === undefined) return;
      this.emit({
        ...base,
        summary: { kind: "other", label: "token_usage" },
        tokenUsage,
      });
      return;
    }
    const finalReplyIndex = subagent ? -1 : claudeFinalReplyIndex(item, summaries);
    if (liveMainConversation && this.watcherOptions.onUsageLimit) {
      const usageLimitWarning = claudeUsageLimitWarning(base, summaries);
      if (usageLimitWarning) this.watcherOptions.onUsageLimit(usageLimitWarning);
    }
    for (const [index, summary] of summaries.entries()) {
      const fields = { ...base, ...optional(index === 0 ? tokenUsage : undefined, "tokenUsage") };
      this.emit(
        summary.kind === "assistant_message" && index === finalReplyIndex
          ? { ...fields, summary, final: true }
          : { ...fields, summary },
      );
    }
  }

  private observeMainRecord({ path, item, turnId }: ClaudeTranscriptFields, proof: LineProof) {
    if (proof.record) this.watcherOptions.onLiveRecord?.(item, turnId);
    this.taskPrompts.observe(path, turnId, item, proof.task);
  }
}

/** Returns undefined for a malformed line so the caller can report the drop. */
function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** Publish committed Claude transcript activity and surface malformed or oversized records
 * as live drop warnings (PRD §5.4, C-CLAUDE-15). */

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
    const isVerifiedForwardRead = source === "forward" && hasTaskProof;
    let wholeRecordHasForwardProof = isVerifiedForwardRead && !startsWithUnverifiedBytes;
    for (const line of lines) {
      this.publishLine(path, line, source, hasTaskProof, wholeRecordHasForwardProof);
      wholeRecordHasForwardProof = isVerifiedForwardRead;
    }
  }

  /** Emit one line taken as complete (a transcript's last, un-terminated record at its end). */
  emitLine(path: string, line: string, cursor?: TranscriptCursor): void {
    const wholeRecordHasForwardProof = cursor?.pendingRecordHasForwardProof === true;
    this.publishLine(path, line, this.liveSource(path, cursor), false, wholeRecordHasForwardProof);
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
    hasTaskPromptProof = false,
    wholeRecordHasForwardProof = false,
  ): void {
    const item = this.parseRecord(path, line);
    if (item === undefined) return;
    const turnId = this.turns.observe(path, item);
    if (this.turns.correlationDisabled) this.userPrompts.clearUnpaired();
    const subagent = this.subagentPaths.has(path);
    const liveMainConversation = source === "forward" && !subagent;
    if (liveMainConversation) {
      if (wholeRecordHasForwardProof) this.watcherOptions.onLiveRecord?.(item, turnId);
      this.taskPrompts.observe(path, turnId, item, hasTaskPromptProof);
    }
    if (source !== "history") this.userPrompts.observeForwardRecord(path, turnId, item);
    this.publishActivity(path, item, turnId, subagent, liveMainConversation);
  }

  private publishActivity(
    path: string,
    item: unknown,
    turnId: string | undefined,
    subagent: boolean,
    liveMainConversation: boolean,
  ): void {
    const summaries = summarizeClaudeRecord(item);
    const tokenUsage = claudeTokenUsage(item);
    if (summaries.length === 0) {
      if (tokenUsage === undefined) return;
      this.emit({
        ...this.eventFields(path, item, turnId),
        summary: { kind: "other", label: "token_usage" },
        tokenUsage,
      });
      return;
    }
    const finalReplyIndex = subagent ? -1 : claudeFinalReplyIndex(item, summaries);
    const base = this.eventFields(path, item, turnId);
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

  private eventFields(path: string, item: unknown, turnId?: string) {
    return { elwoodSessionId: this.elwoodSessionId, path, item, ...optional(turnId, "turnId") };
  }

  private parseRecord(path: string, line: string): unknown {
    if (!line.trim()) return undefined;
    try {
      return JSON.parse(line);
    } catch {
      this.drops.record(path);
      return undefined;
    }
  }
}

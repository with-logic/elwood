/** Observe only fresh /model results on this Claude session's main transcript (PRD §5.3, C-API-24). */

import { errnoCode } from "../../core/errors.ts";
import type { ClaudeReasoningEffort } from "../../core/reasoning-effort.ts";
import { OwnedTranscriptCursor, withOwnedTranscript } from "../../core/transcript/owned-cursor.ts";
import type { ClaudeHookEvent } from "../hooks/index.ts";
import { createClaudeModelResultObserver, type ModelCommandResult } from "./command-result.ts";

export type ReadModelCommand = () => ModelCommandResult | "pending" | undefined;
export class ClaudeModelCommands {
  private transcript: { path: string; nativeSessionId: string } | undefined;
  private readonly nativeSessionId: () => string | null | undefined;
  constructor(nativeSessionId: () => string | null | undefined) {
    this.nativeSessionId = nativeSessionId;
  }
  observeHook(event: ClaudeHookEvent): void {
    if (event["agent_id"] !== undefined || !event.transcript_path) return;
    const expectedNativeSessionId = this.nativeSessionId() ?? this.transcript?.nativeSessionId;
    if (expectedNativeSessionId !== undefined && expectedNativeSessionId !== event.session_id)
      return;
    if (
      event.transcript_path !== this.transcript?.path ||
      event.session_id !== this.transcript.nativeSessionId
    )
      this.transcript = { path: event.transcript_path, nativeSessionId: event.session_id };
  }
  /** Called immediately before the physical apply write, including a cache warning's Enter. */
  begin(target: string, effort?: ClaudeReasoningEffort): ReadModelCommand | undefined {
    const transcript = this.transcript;
    if (transcript === undefined) return;
    const { path, nativeSessionId } = transcript;
    const baselineTimestampMs = Date.now();
    let appended: ReturnType<OwnedTranscriptCursor["appendedRecords"]> | undefined;
    try {
      appended = withOwnedTranscript(path, (_fd, stat) =>
        new OwnedTranscriptCursor(path, stat).appendedRecords(baselineTimestampMs),
      );
    } catch (error) {
      // Claude can advertise its session's path before writing the first transcript line.
      if (errnoCode(error) !== "ENOENT") return;
    }
    const interpret = createClaudeModelResultObserver(nativeSessionId, target, effort);
    let result: ModelCommandResult | undefined;
    let failed = false;
    return () => {
      if (
        failed ||
        this.transcript !== transcript ||
        (this.nativeSessionId() ?? nativeSessionId) !== nativeSessionId
      )
        return;
      try {
        appended ??= withOwnedTranscript(path, (_fd, stat) =>
          new OwnedTranscriptCursor(path, stat, 0).appendedRecords(baselineTimestampMs),
        );
        const { records, pending } = appended();
        for (const row of records) result = interpret(row) ?? result;
        return pending ? "pending" : result;
      } catch (error) {
        failed = appended !== undefined || errnoCode(error) !== "ENOENT";
        return undefined;
      }
    };
  }
}

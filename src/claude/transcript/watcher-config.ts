/**
 * Public construction options for the Claude transcript watcher.
 * Implements PRD §5.4 (C-CLAUDE-15, C-API-68): live record observation and diagnostics.
 */

import type { ClaudeUsageLimitWarning } from "../../core/warnings/transcript.ts";
import type { TranscriptDropNotice, TranscriptReadErrorNotice } from "./drops.ts";

/** Live record observation, diagnostics, and watcher configuration. */
export type TranscriptWatcherOptions = {
  /** A complete forward record from the identity-verified main transcript. */
  readonly onLiveRecord?: (item: unknown, turnId: string | undefined) => void;
  readonly onDrop?: (notice: TranscriptDropNotice) => void;
  readonly onUsageLimit?: (warning: ClaudeUsageLimitWarning) => void;
  readonly onReadError?: (notice: TranscriptReadErrorNotice) => void;
  /** A programming error escaped transcript delivery and stopped the watcher. */
  readonly onFailure?: (error: unknown, phase: "poll" | "write_boundary") => void;
  /** Poll cadence override (defaults to the watcher default); tests use a short interval. */
  readonly pollIntervalMs?: number;
  /** Run deferred hook activity in the session's transcript delivery boundary. */
  readonly taskPromptDelivery?: (work: () => void) => void;
  /**
   * Monotonic clock for the PTY-exit drain's wall-clock slice. Tests inject a
   * controlled clock so a multi-chunk drain is deterministic rather than a race
   * against real time; production uses `Date.now`.
   */
  readonly now?: () => number;
};

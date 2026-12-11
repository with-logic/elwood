/** Transcript observer diagnostics and native quota warnings (PRD §5.4/§5.7). */
import type { RateLimitReachedType } from "../../codex/transcript/payload.ts";

import type { PollErrorReason } from "./reasons.ts";

export type CodexTranscriptFailurePhase = "poll" | "final_flush";
export type ClaudeTranscriptFailurePhase = CodexTranscriptFailurePhase | "write_boundary";

export type TranscriptFailureWarning = {
  readonly elwoodSessionId: string;
  readonly source: "terminal";
  readonly code: "transcript_poll_stopped";
  readonly severity: "warning";
  readonly message: string;
  /** A bounded error token with no transcript content. */
  readonly reason: PollErrorReason;
  readonly raw: string;
} & (
  | { readonly agent: "claude"; readonly phase: ClaudeTranscriptFailurePhase }
  | { readonly agent: "codex"; readonly phase: CodexTranscriptFailurePhase }
);

export type TranscriptListenerErrorWarning = {
  readonly elwoodSessionId: string;
  readonly agent: "codex";
  readonly source: "terminal";
  readonly code: "transcript_listener_error";
  readonly severity: "warning";
  readonly message: string;
  readonly channel: "codex:transcript" | "activity";
  readonly raw: string;
};

export type ClaudePromptListenerErrorWarning = {
  readonly elwoodSessionId: string;
  readonly agent: "claude";
  readonly source: "terminal";
  readonly code: "claude_prompt_listener_error";
  readonly severity: "warning";
  readonly message: string;
  readonly channel: "activity";
  readonly raw: string;
};

export type TranscriptTurnObserverErrorWarning<Agent extends "claude" | "codex"> = {
  readonly elwoodSessionId: string;
  readonly agent: Agent;
  readonly source: "terminal";
  readonly code: `${Agent}_transcript_turn_observer_error`;
  readonly severity: "warning";
  readonly message: string;
  readonly raw: string;
};

/** Affirmative usage-cap rejection from a committed Claude transcript record. */
export type ClaudeUsageLimitWarning = {
  readonly elwoodSessionId: string;
  readonly agent: "claude";
  readonly source: "transcript";
  readonly code: "usage_limit_reached";
  readonly severity: "warning";
  readonly message: string;
  readonly transcriptPath: string;
  readonly turnId?: string;
  readonly limitName?: string;
  readonly nativeLimitType?: string;
  readonly resetsAtUnixSeconds?: number;
  readonly raw: string;
};

export type CodexUsageLimitDetails = {
  readonly limitId?: string;
  readonly limitName?: string;
  readonly primaryResetsAtUnixSeconds?: number;
  readonly secondaryResetsAtUnixSeconds?: number;
};

/** Affirmative usage or credit rejection from a Codex rate-limit snapshot. */
export type CodexUsageLimitWarning = CodexUsageLimitDetails & {
  readonly elwoodSessionId: string;
  readonly agent: "codex";
  readonly source: "transcript";
  readonly code: "usage_limit_reached";
  readonly severity: "warning";
  readonly message: string;
  readonly transcriptPath: string;
  readonly nativeLimitType: RateLimitReachedType;
  readonly turnId?: never;
  readonly resetsAtUnixSeconds?: never;
  readonly raw: RateLimitReachedType;
};

export type UsageLimitWarning = ClaudeUsageLimitWarning | CodexUsageLimitWarning;

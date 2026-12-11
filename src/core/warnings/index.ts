/** Live-only, nonpersistent warnings with no prompt or transcript content (PRD §5.7, §8.2).
 * Error codes are allowlisted except the system fs errno in `transcript_read_error.lastErrorCode`. */
import type { ElwoodAgentKind } from "../activity/index.ts";
import type { StartupPromptLabelFor } from "../startup/automation.ts";
import type { LoginExpiredWarning, LoginExpiringWarning } from "./auth.ts";
import type { AutotrustUnverifiedWarning } from "./autotrust.ts";
import type { BackstopInputUnconfirmedWarning } from "./backstop-input.ts";
import type { ClaudeTurnHistoryFullWarning } from "./claude-turns.ts";
import type { DeliveryObserverFailedWarning } from "./delivery.ts";
import type { DialogObserverFailedWarning } from "./dialogs.ts";
import type { ImageCopyRemovalFailedWarning } from "./images.ts";
import type * as lifecycle from "./lifecycle.ts";
import type { PromptStartUnconfirmedWarning } from "./prompt-start.ts";
import type * as questions from "./questions.ts";
import type {
  DropCause,
  PollErrorReason,
  PollPhase,
  ReapErrorCode,
  ResizeErrorCode,
} from "./reasons.ts";
import type { ScreenUnrecognizedWarning } from "./screen.ts";
import type * as transcript from "./transcript.ts";
import type { TurnEndHoldExpiredWarning } from "./turn-end-hold.ts";
import type * as version from "./version.ts";

export type ElwoodWarningEvent =
  | ClaudeTurnHistoryFullWarning
  | ScreenUnrecognizedWarning
  | TurnEndHoldExpiredWarning
  | questions.QuestionAutomationDisabledWarning
  | ReturnType<typeof questions.questionEndUnconfirmedWarning>
  | questions.QuestionObserverFailedWarning
  | DialogObserverFailedWarning
  | DeliveryObserverFailedWarning
  | PromptStartUnconfirmedWarning
  | BackstopInputUnconfirmedWarning
  | AutotrustUnverifiedWarning
  | LoginExpiringWarning
  | transcript.TranscriptListenerErrorWarning
  | transcript.ClaudePromptListenerErrorWarning
  | transcript.TranscriptTurnObserverErrorWarning<"claude">
  | transcript.TranscriptTurnObserverErrorWarning<"codex">
  | transcript.UsageLimitWarning
  | ImageCopyRemovalFailedWarning
  | version.VersionUnparseableWarning
  | version.AgentVersionNewerThanVerifiedWarning
  | lifecycle.CodexRolloutWarning
  | lifecycle.AgentUpdateFailedWarning
  | lifecycle.ObserverFailureWarning
  | lifecycle.TurnCommitWaitExpiredWarning
  | lifecycle.InitialReadinessWarning
  | lifecycle.FrameObserverFailedWarning
  | lifecycle.ClaudeQueuedTurnUnconfirmedWarning
  | {
      readonly elwoodSessionId: string;
      readonly agent: "codex";
      readonly source: "terminal";
      readonly code: "mcp_server_not_logged_in";
      readonly severity: "warning";
      readonly message: string;
      readonly mcpServerName: string;
      readonly recoveryCommand: string;
      readonly raw: string;
    }
  | LoginExpiredWarning
  | {
      readonly elwoodSessionId: string;
      readonly agent: "codex";
      readonly source: "terminal";
      readonly code: "mcp_startup_incomplete";
      readonly severity: "warning";
      readonly message: string;
      readonly failedServers: readonly string[];
      readonly recoveryCommands: readonly string[];
      readonly raw: string;
    }
  | {
      readonly elwoodSessionId: string;
      readonly agent: "codex";
      readonly source: "lifecycle";
      readonly code: "codex_default_model_persisted";
      readonly severity: "warning";
      readonly message: string;
      readonly raw: string;
    }
  | {
      // Content-free: the clipboard restore after a Codex image attach failed, so the user's
      // prior clipboard may be lost. No clipboard contents (C-API-46).
      readonly elwoodSessionId: string;
      readonly agent: "codex";
      readonly source: "lifecycle";
      readonly code: "clipboard_restore_failed";
      readonly severity: "warning";
      readonly message: string;
      readonly raw: string;
    }
  | {
      readonly elwoodSessionId: string;
      // Shared: either adapter's bounded transcript cursor can drop committed data.
      readonly agent: ElwoodAgentKind;
      readonly source: "terminal";
      readonly code: "transcript_records_dropped";
      readonly severity: "warning";
      readonly message: string;
      // Why data was lost, as a fixed token: an unparseable committed record, an over-length
      // record discarded through its next newline, or an unread teardown backlog. Live-only and
      // count-free, coalesced to at most one warning per (path, cause) per scan pass.
      readonly cause: DropCause;
      readonly transcriptPath: string;
      readonly raw: string;
    }
  | {
      readonly elwoodSessionId: string;
      readonly agent: ElwoodAgentKind;
      readonly source: "terminal";
      readonly code: "transcript_read_error";
      readonly severity: "warning";
      readonly message: string;
      // Native errno and path only, once per contained read error.
      readonly lastErrorCode: string;
      readonly transcriptPath: string;
      readonly raw: string;
    }
  | {
      readonly elwoodSessionId: string;
      readonly agent: ElwoodAgentKind;
      readonly source: "terminal";
      readonly code: "transcript_poll_stopped";
      readonly severity: "warning";
      readonly message: string;
      // A short, allowlisted error reason only — never raw transcript content.
      readonly reason: PollErrorReason;
      // Which lifecycle phase failed: a live periodic poll or the final flush at
      // PTY exit — so lost trailing shutdown activity is distinguishable from a
      // live-watcher poll failure without a distinct warning code.
      readonly phase: PollPhase;
      readonly raw: string;
    }
  | StartupPromptWriteFailed<"claude">
  | StartupPromptWriteFailed<"codex">
  | {
      readonly elwoodSessionId: string;
      readonly agent: ElwoodAgentKind;
      readonly source: "lifecycle";
      readonly code: "reap_failed";
      readonly severity: "warning";
      readonly message: string;
      // The leaked leader's process-group id and a normalized, allowlisted error
      // code only (e.g. "EPERM"): enough to locate + explain the un-reaped group,
      // never a raw system message or conversation content (§5.7, C-LIFE-10).
      readonly processGroupId: number;
      readonly errorCode: ReapErrorCode;
      readonly raw: string;
    }
  | {
      readonly elwoodSessionId: string;
      readonly agent: "claude";
      readonly source: "lifecycle";
      readonly code: "resize_restore_failed";
      readonly severity: "warning";
      readonly message: string;
      // The narrow-bootstrap restore failed with a real (non-closed) resize error,
      // so Claude stays at its safe bootstrap width. Carries only the size Elwood
      // tried to restore and a normalized, allowlisted error code — never a raw
      // system message or conversation content (§5.3, §5.7, C-API-39).
      readonly requestedCols: number;
      readonly requestedRows: number;
      readonly errorCode: ResizeErrorCode;
      readonly raw: string;
    }
  | {
      readonly elwoodSessionId: string;
      readonly agent: ElwoodAgentKind;
      readonly source: "lifecycle";
      readonly code: "initial_ready_fallback";
      readonly severity: "warning";
      readonly message: string;
      // Recording the one-shot initial-ready transition threw (a lifecycle-event
      // listener), so Elwood released the control queue directly (anti-starvation)
      // while emitted lifecycle events may be stale. Content-free — never a raw
      // system message or conversation content (§5.3, §5.7, C-API-42).
      readonly raw: string;
    };

/**
 * A rejected startup-prompt PTY write, discriminated by agent so the LABEL is
 * agent-correlated: an impossible pairing like Claude + `update` or Codex +
 * `browser_tools` is unrepresentable (§5.4). The label is a bounded id from the
 * agent's fixed startup-prompt set only — never raw prompt/screen content. Whether the
 * prompt is retried is the responder's (§5.7).
 */
export type StartupPromptWriteFailed<A extends ElwoodAgentKind> = {
  readonly elwoodSessionId: string;
  readonly agent: A;
  readonly source: "terminal";
  readonly code: "startup_prompt_write_failed";
  readonly severity: "warning";
  readonly message: string;
  readonly label: StartupPromptLabelFor<A>;
  readonly raw: string;
};

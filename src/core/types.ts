/** Public library types shared across Elwood adapters (PRD §5 and §9). */

import type {
  ClaudeHookCommonResultFor,
  ClaudeHookEvent,
  ClaudeHookEventFor,
  ClaudeHookEventName,
  ClaudeHookHandlers,
  ClaudeHookResult,
} from "../claude/hooks/index.ts";
import type { CodexHookEventName } from "../codex/hooks/names.ts";
import type { ElwoodActivityEvent } from "./activity/index.ts";
import type { ElwoodDeliveryEvent } from "./delivery/types.ts";
import type { ElwoodDialogEvent } from "./dialogs/types.ts";
import type { ElwoodLoopEvent } from "./loops/types.ts";
import type { ElwoodQuestionEvent } from "./questions/types.ts";
import type { ClaudeReasoningEffort } from "./reasoning-effort.ts";
import type { ElwoodSessionStatus } from "./status-categories.ts";
import type { ElwoodWarningEvent } from "./warnings/index.ts";

export type { ElwoodSessionStatus, ElwoodWarningEvent };

export type TerminalSize = {
  readonly cols: number;
  readonly rows: number;
};

/** The kinds of evidence that can drive a session status transition. */
export type ElwoodStatusEvidence =
  | "startup_usable"
  | "initial_ready"
  | "hook_turn_started"
  | "transcript_turn_started"
  | "transcript_turn_ended"
  | "hook_turn_ended"
  | "rollout_turn_ended"
  | "rendered_turn_started"
  | "rendered_turn_ended"
  | "caller_submitted"
  | "blocking_prompt_shown"
  | "blocking_prompt_cleared"
  | "terminal_exited"
  | "stop_completed"
  | "kill_completed"
  | "teardown_completed";

/** One live-only status-decision log entry; `to` is undefined when ignored. */
export type ElwoodStatusDecision = {
  readonly evidence: ElwoodStatusEvidence;
  readonly from: ElwoodSessionStatus;
  readonly to: ElwoodSessionStatus | undefined;
  readonly reason: string;
};

export type StatusMatch = (status: ElwoodSessionStatus) => boolean;
export type ActivityMatch = (event: ElwoodActivityEvent) => boolean;

export type ClaudePermissionMode =
  | "default"
  | "acceptEdits"
  | "plan"
  | "auto"
  | "dontAsk"
  | "bypassPermissions";

export type ClaudeToolRule = string;
export type ClaudeSettingsOverrides = Readonly<Record<string, unknown>>;

/**
 * Launch-only overrides for the inherited environment used by probes and the child shell.
 * Values overlay a snapshot of `process.env`; `undefined` removes a variable. Overrides
 * are not persisted and must be supplied again when resuming a session.
 */
export type LaunchEnvironmentOverrides = Readonly<Record<string, string | undefined>>;

export type StartClaudeOptions = {
  readonly cwd: string;
  readonly env?: LaunchEnvironmentOverrides;
  readonly stateDir?: string;
  readonly name?: string;
  readonly initialSize?: TerminalSize;
  readonly hooks?: ClaudeHookHandlers;
  readonly persona?: string;
  readonly model?: string;
  readonly reasoningEffort?: ClaudeReasoningEffort;
  readonly fastMode?: boolean;
  readonly permissionMode?: ClaudePermissionMode;
  readonly allowedTools?: readonly ClaudeToolRule[];
  readonly disallowedTools?: readonly ClaudeToolRule[];
  readonly tools?: readonly ClaudeToolRule[];
  readonly settingsOverrides?: ClaudeSettingsOverrides;
  /** Agent-neutral "never ask": expands to `permissionMode: "bypassPermissions"` (C-API-54). */
  readonly highTrust?: boolean;
  readonly autoupdate?: boolean;
  readonly autotrust?: boolean;
  readonly hookTimeoutMs?: number;
  /**
   * Milliseconds after the first frame at which `initial_ready_backstop` warns that no
   * configured composer appeared: a whole number from 10,000 to 3,600,000, 60,000 by default.
   * From then on held input goes to the first screen without a hold (PRD §5.3), never one on
   * the startup denylist. Not persisted (C-API-75, C-API-76).
   */
  readonly readinessBackstopMs?: number;
  readonly strictVersionCheck?: boolean;
};

export type ResumeClaudeOptions = {
  readonly settingsOverrides?: ClaudeSettingsOverrides;
  readonly elwoodSessionId: string;
  readonly cwd?: string;
  readonly env?: LaunchEnvironmentOverrides;
  readonly stateDir?: string;
  readonly hooks?: ClaudeHookHandlers;
  readonly initialSize?: TerminalSize;
  readonly model?: string;
  readonly reasoningEffort?: ClaudeReasoningEffort;
  readonly fastMode?: boolean;
  readonly permissionMode?: ClaudePermissionMode;
  readonly allowedTools?: readonly ClaudeToolRule[];
  readonly disallowedTools?: readonly ClaudeToolRule[];
  readonly tools?: readonly ClaudeToolRule[];
  readonly highTrust?: boolean;
  readonly autoupdate?: boolean;
  readonly autotrust?: boolean;
  readonly hookTimeoutMs?: number;
  /**
   * Milliseconds after the first frame at which `initial_ready_backstop` warns that no
   * configured composer appeared: a whole number from 10,000 to 3,600,000, 60,000 by default.
   * From then on held input goes to the first screen without a hold (PRD §5.3), never one on
   * the startup denylist. Not persisted (C-API-75, C-API-76).
   */
  readonly readinessBackstopMs?: number;
  readonly strictVersionCheck?: boolean;
};

export type HookErrorEvent = {
  readonly elwoodSessionId: string;
  readonly hookEventName: ClaudeHookEventName | CodexHookEventName | "Unknown";
  readonly category:
    | "timeout"
    | "handler_error"
    | "invalid_input"
    | "invalid_response"
    | "bridge_error";
  readonly message: string;
  readonly timeoutMs?: number;
};

/** Events every adapter session emits with identical payload shapes (§5.7). */
export type ElwoodCommonEventMap = {
  readonly "terminal:data": { readonly elwoodSessionId: string; readonly data: string };
  readonly "terminal:exit": {
    readonly elwoodSessionId: string;
    readonly exitCode: number;
    readonly signal?: number;
  };
  readonly status: {
    readonly elwoodSessionId: string;
    readonly status: ElwoodSessionStatus;
  };
  readonly activity: ElwoodActivityEvent;
  readonly warning: ElwoodWarningEvent;
  readonly loop: ElwoodLoopEvent;
  readonly question: ElwoodQuestionEvent;
  readonly hookError: HookErrorEvent;
  readonly delivery: ElwoodDeliveryEvent;
};

export type ElwoodCommonEventName = keyof ElwoodCommonEventMap;

/** Common session events, typed Claude hooks, and Claude workspace trust events. */
export type ClaudeEventMap = ElwoodCommonEventMap & {
  readonly dialog: ElwoodDialogEvent<"claude">;
  readonly hook: ClaudeHookEvent;
} & {
  readonly [K in `hook:${ClaudeHookEventName}`]: K extends `hook:${infer N}`
    ? N extends ClaudeHookEventName
      ? ClaudeHookEventFor<N>
      : never
    : never;
};

export type ClaudeEventName = keyof ClaudeEventMap;

export type ClaudeEventHandler<E extends ClaudeEventName> = (
  event: ClaudeEventMap[E],
) => E extends `hook:${infer K}`
  ? K extends ClaudeHookEventName
    ? ClaudeHookCommonResultFor<K> | Promise<ClaudeHookCommonResultFor<K>>
    : ClaudeHookResult | Promise<ClaudeHookResult>
  : void;

/** @deprecated Claude-specific despite the generic name; use `ClaudeEventMap`. */
export type ElwoodEventMap = ClaudeEventMap;
/** @deprecated Claude-specific despite the generic name; use `ClaudeEventName`. */
export type ElwoodEventName = ClaudeEventName;
/** @deprecated Claude-specific despite the generic name; use `ClaudeEventHandler`. */
export type ElwoodEventHandler<E extends ClaudeEventName> = ClaudeEventHandler<E>;

export type Unsubscribe = () => void;

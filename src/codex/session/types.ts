/**
 * Public Codex session API types.
 * Implements PRD §5.5, §5.6, and §5.7.
 */

import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import type {
  ElwoodDialogAnswerOptions,
  ElwoodDialogEvent,
  ElwoodDialogRequest,
} from "../../core/dialogs/types.ts";
import type { CodexSendPromptOptions, SendOptions } from "../../core/images/types.ts";
import type { InputTargetTimeoutOptions } from "../../core/input/input-target-policy.ts";
import type { LoopControls } from "../../core/loops/loop-controls.ts";
import type { CodexModelOption } from "../../core/models/rows.ts";
import type { QuestionControls } from "../../core/questions/types.ts";
import type { CodexReasoningEffort } from "../../core/reasoning-effort.ts";
import type { CodexServiceTier } from "../../core/speed/types.ts";
import type { StatsControls } from "../../core/stats/snapshot-types.ts";
import type {
  ActivityMatch,
  ElwoodCommonEventMap,
  ElwoodSessionStatus,
  ElwoodStatusDecision,
  LaunchEnvironmentOverrides,
  StatusMatch,
  TerminalSize,
  Unsubscribe,
} from "../../core/types.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { ScreenControls } from "../../terminal/screen.ts";
import type {
  CodexHookCommonResultFor,
  CodexHookEvent,
  CodexHookEventFor,
  CodexHookEventName,
  CodexHookHandlers,
} from "../hooks/index.ts";
import type { CodexTranscriptEvent } from "../transcript/index.ts";

export type CodexSandboxMode = "read-only" | "workspace-write" | "danger-full-access";
export type CodexApprovalPolicy = "untrusted" | "on-request" | "never";

export type StartCodexOptions = InputTargetTimeoutOptions & {
  readonly cwd: string;
  readonly env?: LaunchEnvironmentOverrides;
  readonly stateDir?: string;
  readonly initialSize?: TerminalSize;
  readonly hooks?: CodexHookHandlers;
  readonly persona?: string;
  readonly model?: string;
  readonly reasoningEffort?: CodexReasoningEffort;
  readonly serviceTier?: CodexServiceTier;
  readonly profile?: string;
  readonly sandbox?: CodexSandboxMode;
  readonly approvalPolicy?: CodexApprovalPolicy;
  readonly configOverrides?: readonly string[];
  /** Agent-neutral "never ask": expands to `danger-full-access` + `never` (C-API-54). */
  readonly highTrust?: boolean;
  readonly autoupdate?: boolean;
  readonly autotrust?: boolean;
  readonly hookTimeoutMs?: number;
  /**
   * Milliseconds after the first frame at which `initial_ready_backstop` warns that no
   * configured composer appeared: a whole number from 10,000 to 3,600,000, 60,000 by default.
   * Held input waits for a recognized composer (PRD §5.3). Not persisted (C-API-75, C-API-76).
   */
  readonly readinessBackstopMs?: number;
  readonly strictVersionCheck?: boolean;
};

export type ResumeCodexOptions = InputTargetTimeoutOptions & {
  readonly configOverrides?: readonly string[];
  readonly elwoodSessionId: string;
  readonly cwd?: string;
  readonly env?: LaunchEnvironmentOverrides;
  readonly stateDir?: string;
  readonly hooks?: CodexHookHandlers;
  readonly initialSize?: TerminalSize;
  readonly reasoningEffort?: CodexReasoningEffort;
  readonly serviceTier?: CodexServiceTier;
  readonly sandbox?: CodexSandboxMode;
  readonly approvalPolicy?: CodexApprovalPolicy;
  readonly highTrust?: boolean;
  readonly autoupdate?: boolean;
  readonly autotrust?: boolean;
  readonly hookTimeoutMs?: number;
  /**
   * Milliseconds after the first frame at which `initial_ready_backstop` warns that no
   * configured composer appeared: a whole number from 10,000 to 3,600,000, 60,000 by default.
   * Held input waits for a recognized composer (PRD §5.3). Not persisted (C-API-75, C-API-76).
   */
  readonly readinessBackstopMs?: number;
  readonly strictVersionCheck?: boolean;
};

export type CodexEventMap = ElwoodCommonEventMap & {
  readonly hook: CodexHookEvent;
  readonly dialog: ElwoodDialogEvent;
  readonly "codex:transcript": CodexTranscriptEvent;
} & {
  readonly [K in `hook:${CodexHookEventName}`]: K extends `hook:${infer N}`
    ? N extends CodexHookEventName
      ? CodexHookEventFor<N>
      : never
    : never;
};

export type CodexEventName = keyof CodexEventMap;

export type CodexEventHandler<E extends CodexEventName> = (
  event: CodexEventMap[E],
) => E extends `hook:${infer K}`
  ? K extends CodexHookEventName
    ? CodexHookCommonResultFor<K> | Promise<CodexHookCommonResultFor<K>>
    : undefined
  : void;

export interface CodexSessionApi
  extends LoopControls,
    QuestionControls,
    StatsControls,
    ScreenControls {
  readonly elwoodSessionId: string;
  readonly cwd: string;
  readonly status: ElwoodSessionStatus;
  readonly terminal: ElwoodTerminal;

  /** Live-only log of recent status decisions, oldest first, for diagnostics. */
  statusDecisions(): readonly ElwoodStatusDecision[];
  waitForStatus(match: StatusMatch, timeoutMs?: number): Promise<ElwoodSessionStatus>;
  waitForActivity(match: ActivityMatch, timeoutMs?: number): Promise<ElwoodActivityEvent>;
  /** List the verified workspace trust prompt and the update offer Elwood does not skip. */
  listDialogs(): Promise<readonly ElwoodDialogRequest[]>;
  /**
   * Answer trust with `autotrust: false`, or the update offer with a skip choice. Raw startup
   * input during a pending answer cancels it. Earlier input can leave an offer listed to answer.
   */
  answerDialog(
    requestId: string,
    choiceId: string,
    options?: ElwoodDialogAnswerOptions,
  ): Promise<void>;

  on<E extends CodexEventName>(event: E, handler: CodexEventHandler<E>): Unsubscribe;
  off<E extends CodexEventName>(event: E, handler: CodexEventHandler<E>): void;

  sendPrompt(prompt: string, options?: CodexSendPromptOptions): Promise<void>;
  sendMessage(message: string, options?: SendOptions): Promise<void>;
  sendGuidance(message: string, options?: SendOptions): Promise<void>;
  sendKeys(input: string | Uint8Array): Promise<void>;
  resize(size: TerminalSize): Promise<void>;
  interrupt(options?: { readonly timeoutMs?: number }): Promise<void>;
  compact(options?: { readonly timeoutMs?: number }): Promise<void>;
  listModels(options?: { readonly timeoutMs?: number }): Promise<readonly CodexModelOption[]>;
  setModel(id: string, options?: { readonly timeoutMs?: number }): Promise<void>;
  stop(): Promise<void>;
  kill(): Promise<void>;
  teardown(): Promise<void>;
}

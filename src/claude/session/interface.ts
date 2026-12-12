/**
 * The Claude-typed live-session surface (`ClaudeSessionApi`): the shape the PTY-backed
 * session object satisfies. It is the PUBLIC low-level interface returned by the eager
 * `startClaude`/`resumeClaude` factories and exposed through `ClaudeSession.session`;
 * `src/index.ts` exports it and the CHANGELOG documents it as the supported low-level type.
 * Most callers should prefer the ergonomic `ClaudeSession` class (src/claude/simple.ts),
 * which wraps and delegates to this. Implements PRD §5 public API.
 */

import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import type { ElwoodDialogAnswerOptions, ElwoodDialogRequest } from "../../core/dialogs/types.ts";
import type { SendOptions, SendPromptOptions } from "../../core/images/types.ts";
import type { LoopControls } from "../../core/loops/loop-controls.ts";
import type { AgentModelOption } from "../../core/models/rows.ts";
import type { QuestionControls } from "../../core/questions/types.ts";
import type { StatsControls } from "../../core/stats/snapshot-types.ts";
import type {
  ActivityMatch,
  ElwoodEventHandler,
  ElwoodEventName,
  ElwoodSessionStatus,
  ElwoodStatusDecision,
  StatusMatch,
  TerminalSize,
  Unsubscribe,
} from "../../core/types.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { ScreenControls } from "../../terminal/screen.ts";
import type { ClaudeLoginOptions } from "../login/types.ts";

export interface ClaudeSessionApi
  extends LoopControls,
    QuestionControls,
    StatsControls,
    ScreenControls {
  readonly elwoodSessionId: string;
  readonly cwd: string;
  readonly status: ElwoodSessionStatus;
  readonly terminal: ElwoodTerminal;
  statusDecisions(): readonly ElwoodStatusDecision[];
  waitForStatus(match: StatusMatch, timeoutMs?: number): Promise<ElwoodSessionStatus>;
  waitForActivity(match: ActivityMatch, timeoutMs?: number): Promise<ElwoodActivityEvent>;

  on<E extends ElwoodEventName>(event: E, handler: ElwoodEventHandler<E>): Unsubscribe;
  off<E extends ElwoodEventName>(event: E, handler: ElwoodEventHandler<E>): void;

  listDialogs(): Promise<readonly ElwoodDialogRequest<"claude">[]>;
  /** Resolve on native trust acceptance or the expected exit after declining.
   * Reject if the dialog is unavailable or the answer is invalid or unverified. */
  answerDialog(
    requestId: string,
    choiceId: string,
    options?: ElwoodDialogAnswerOptions,
  ): Promise<void>;
  sendPrompt(prompt: string, options?: SendPromptOptions): Promise<void>;
  sendMessage(message: string, options?: SendOptions): Promise<void>;
  sendGuidance(message: string, options?: SendOptions): Promise<void>;
  sendKeys(input: string | Uint8Array): Promise<void>;
  resize(size: TerminalSize): Promise<void>;
  interrupt(options?: { readonly timeoutMs?: number }): Promise<void>;
  compact(options?: { readonly timeoutMs?: number }): Promise<void>;
  listModels(options?: { readonly timeoutMs?: number }): Promise<readonly AgentModelOption[]>;
  setModel(id: string, options?: { readonly timeoutMs?: number }): Promise<void>;
  /** Drive the interactive `/login` re-authentication flow to recover a lapsed login (C-API-43). */
  login(options: ClaudeLoginOptions): Promise<void>;
  stop(): Promise<void>;
  kill(): Promise<void>;
  teardown(): Promise<void>;
}

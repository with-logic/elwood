/** Shared session input, commands and screen reads (PRD §5.3, §5.7, §5.9, §5.14). */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import { waitUntilAttachSafe } from "../../core/images/chip-wait.ts";
import { sessionImageBudget } from "../../core/images/queued-budget.ts";
import type { CodexSendPromptOptions, SendOptions } from "../../core/images/types.ts";
import { writeQueuedInput } from "../../core/input/index.ts";
import { resolvePromptSubmission } from "../../core/input/prompt-input-target.ts";
import {
  checkedSendSignal,
  messageKind,
  submissionControlOptions,
  submissionStartError,
} from "../../core/input/submission-cancel.ts";
import type { InterruptRetry } from "../../core/interrupt.ts";
import type { ElwoodLoopRequest, ElwoodLoopSnapshot } from "../../core/loops/types.ts";
import { isCallerInputIntervention } from "../../core/models/intervention.ts";
import type { ModelPickerSpec } from "../../core/models/picker.ts";
import type { AgentModelOption } from "../../core/models/rows.ts";
import { submissionAttempt } from "../../core/simple/submission-context.ts";
import type { TerminalReplayBuffer } from "../../core/terminal-replay.ts";
import type { TerminalSize } from "../../core/types.ts";
import { screenUnrecognizedWarning } from "../../core/warnings/screen.ts";
import type { PtyProcess } from "../../pty/types.ts";
import type { PersistedLoopDefinition } from "../../state/loop-store.ts";
import type { SessionRuntime } from "../../state/runtime-paths.ts";
import type { SessionRecord } from "../../state/store.ts";
import { cachedLiveSnapshot, settledLiveSnapshot, subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { ElwoodScreen, ReadScreenOptions } from "../../terminal/screen.ts";
import { readTerminalScreen } from "../../terminal/screen.ts";
import { CommandSurface } from "./commands.ts";
import { type DeliveryOptions, DeliverySessionBase } from "./delivery.ts";
import { type AttachTask, enqueueSubmission, type NativeAttachDriver } from "./image-attach.ts";
import { applyResize, restoreHeldResize } from "./resize.ts";
import { SessionInputOwnership } from "./session-input.ts";
import type { SessionStatusEmitter } from "./status-wiring.ts";
import { type InputGateCheck, withStartupWait } from "./unchecked-startup.ts";

type Timeout = { readonly timeoutMs?: number };
type Resolution = ReturnType<typeof resolvePromptSubmission>;
export abstract class AgentSessionBase extends DeliverySessionBase {
  protected beforeInterruptEscape?(): void;
  protected captureInterruptRetry?(caller: AbortSignal): InterruptRetry | undefined;
  protected abstract readonly picker: ModelPickerSpec;
  private readonly commands: CommandSurface;
  protected constructor(
    agent: ElwoodAgentKind,
    record: SessionRecord,
    stateDir: string,
    runtime: SessionRuntime,
    pty: PtyProcess,
    terminal: ElwoodTerminal,
    statusEvents: SessionStatusEmitter,
    terminalReplay: TerminalReplayBuffer,
    loopDefinitions: readonly PersistedLoopDefinition[],
  ) {
    const ownership = new SessionInputOwnership(terminal);
    super(
      agent,
      record,
      stateDir,
      runtime,
      pty,
      ownership,
      statusEvents,
      terminalReplay,
      loopDefinitions,
    );
    this.commands = new CommandSurface({
      terminal: ownership.automated,
      warnUnrecognizedPicker: () =>
        this.emitWarnings([screenUnrecognizedWarning(this.elwoodSessionId, agent, "model_picker")]),
      inputSignal: () => ownership.signal(),
      observeRendered: (listener) => {
        const read = () => cachedLiveSnapshot(terminal).text;
        terminal.xterm.onWriteParsed(() => listener(read));
      },
      subscribeRender: (listener) => subscribeRender(terminal, listener),
      statusEvents,
      status: () => this.status,
      everReady: () => this.everReady,
      beforeInterruptEscape: () => this.beforeInterruptEscape?.(),
      captureInterruptRetry: () => this.captureInterruptRetry?.(ownership.signal()),
      blocked: () => super.isInputBlocked(),
      picker: () => this.picker,
      controlQueue: this.controlQueue,
      submitDirect: (command, signal) =>
        writeQueuedInput(
          ownership.automated,
          command,
          "command",
          {
            ...this.controls.pasteGuard,
            blocked: () => isCallerInputIntervention(signal.reason) || this.queuedInputBlocked(),
          },
          signal,
        ),
    });
  }
  protected override isInputBlocked(check?: InputGateCheck): boolean {
    return super.isInputBlocked(check) || this.commands.blocksInput(check === "interrupt_retry");
  }
  /** Ordinary queued text and attachments cannot drive a model dialog that they did not open. */
  protected queuedInputBlocked(check?: InputGateCheck): boolean {
    return this.isInputBlocked(check) || this.commands.foreignPickerHoldsInput();
  }
  sendPrompt(prompt: string, options?: CodexSendPromptOptions): Promise<void> {
    return this.enqueue(prompt, resolvePromptSubmission(options, this.everReady), options);
  }
  sendMessage(message: string, options?: SendOptions): Promise<void> {
    return this.enqueue(message, { kind: messageKind(options) }, options);
  }
  sendGuidance(message: string, options?: SendOptions): Promise<void> {
    return this.enqueue(message, { kind: "guidance" }, options);
  }
  sendKeys(input: string | Uint8Array): Promise<void> {
    return this.inSession(async () => {
      await this.terminal.sendInput(input);
      this.loops.callerActivity();
    });
  }
  resize(size: TerminalSize): Promise<void> {
    return this.inSession(() => applyResize(this.pty, this.terminal, size));
  }
  interrupt(options?: Timeout): Promise<void> {
    this.revokeQuestionAnswer();
    return this.inSession(() => this.commands.interrupt(options));
  }
  compact(options?: Timeout): Promise<void> {
    return this.inSession(() => this.commands.compact(options));
  }
  listModels(options?: Timeout): Promise<readonly AgentModelOption[]> {
    return this.inSession(() => this.commands.listModels(options));
  }
  setModel(
    id: string,
    options?: Timeout,
    around?: (flow: () => Promise<void>, signal: AbortSignal) => Promise<void>,
  ): Promise<void> {
    return this.inSession(() => this.commands.setModel(id, options, around));
  }
  /** No status guard: after exit it reads the emulator, then the final screen (C-SCREEN-03). */
  readScreen(options?: ReadScreenOptions): Promise<ElwoodScreen> {
    return readTerminalScreen(this.terminal, options);
  }
  createLoop(request: ElwoodLoopRequest): Promise<ElwoodLoopSnapshot> {
    return this.inSession(() => this.loops.create(request));
  }
  listLoops(): Promise<readonly ElwoodLoopSnapshot[]> {
    return this.inSession(() => this.loops.list(), true);
  }
  cancelLoop(loopId: string): Promise<void> {
    return this.inSession(() => this.loops.cancel(loopId), true);
  }
  protected emptyComposerFrame(): object | undefined {
    const frame = settledLiveSnapshot(this.terminal);
    return frame && this.composerIsEmpty(frame.text) ? frame : undefined;
  }
  protected composerIsEmpty(text: string): boolean {
    return this.picker.isClear(text);
  }
  protected abstract attachImages: NativeAttachDriver;
  protected restoreHeldSize(size: TerminalSize): void {
    void restoreHeldResize(this.pty, this.terminal, size);
  }
  private enqueue(input: string, resolution: Resolution, options?: DeliveryOptions) {
    const startError = submissionStartError(this);
    if (startError) return Promise.reject(startError);
    return this.inSession(() => {
      if ("error" in resolution) throw resolution.error;
      const requestedSignal = checkedSendSignal(options?.signal);
      const { kind, startupWaitMs } = resolution;
      const ledger = this.promptSubmissions;
      const attempt = submissionAttempt(this)?.beforeEnter;
      const { sendId, receipt, follow, capture } = this.openDelivery(options, kind);
      const attribution = this.shouldCaptureApiPrompt(options)
        ? ledger?.captureCaller({ text: input, beforeEnter: attempt, sendId, kind, receipt })
        : undefined;
      const beforeEnter = this.stopCompletion.captureCallerEnter(
        this,
        capture(attribution ?? attempt),
      );
      const control = { ...submissionControlOptions(options, requestedSignal), beforeEnter };
      const unchecked = () => this.queuedInputBlocked("unchecked_startup");
      const blocked = kind === "unchecked_prompt" ? unchecked : this.controls.pasteGuard.blocked;
      const driver = (paths: readonly string[], signal: AbortSignal) => {
        ledger?.revoke();
        const imageChipReader = kind === "unchecked_prompt" ? this.controls.chips : undefined;
        return this.attachImages(paths, signal, blocked, imageChipReader);
      };
      const prepare = withStartupWait(this.terminal, this.firstReadiness.signal, startupWaitMs);
      const send = (attach?: AttachTask) =>
        this.controlQueue.send(input, kind, prepare(attach), control);
      const writable = (signal: AbortSignal) =>
        waitUntilAttachSafe(this.automatedTerminal, blocked, signal);
      const budget = sessionImageBudget(this);
      return follow(enqueueSubmission(options?.images, driver, send, budget, writable));
    });
  }
}

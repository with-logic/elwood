/** Shared session input, commands and screen reads (PRD §5.3, §5.7, §5.9, §5.14). */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import { toError } from "../../core/errors.ts";
import { waitUntilAttachSafe } from "../../core/images/chip-wait.ts";
import { sessionImageBudget } from "../../core/images/queued-budget.ts";
import type { SendOptions, SendPromptOptions } from "../../core/images/types.ts";
import { writeQueuedInput } from "../../core/input/index.ts";
import { resolvePromptTarget } from "../../core/input/prompt-input-target.ts";
import { messageKind, submissionControlOptions } from "../../core/input/submission-cancel.ts";
import { submissionTimeout } from "../../core/input/submission-writes.ts";
import type { ElwoodLoopRequest, ElwoodLoopSnapshot } from "../../core/loops/types.ts";
import { isCallerInputIntervention } from "../../core/models/intervention.ts";
import type { ModelPickerSpec } from "../../core/models/picker.ts";
import type { AgentModelOption } from "../../core/models/rows.ts";
import { submissionAttempt } from "../../core/simple/submission-context.ts";
import { assertStopInput } from "../../core/stop-input.ts";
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
import { DeliverySessionBase } from "./delivery.ts";
import { type AttachTask, enqueueSubmission } from "./image-attach.ts";
import { applyResize, restoreHeldResize } from "./resize.ts";
import { SessionInputOwnership } from "./session-input.ts";
import type { SessionStatusEmitter } from "./status-wiring.ts";

type Timeout = { readonly timeoutMs?: number };
type Resolution = ReturnType<typeof resolvePromptTarget>;
export abstract class AgentSessionBase extends DeliverySessionBase {
  protected get interruptRetryMs(): number | undefined {
    return undefined;
  }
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
    // Resolve the picker lazily because subclass fields initialize after super().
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
      ...(this.interruptRetryMs === undefined ? {} : { interruptRetryMs: this.interruptRetryMs }),
      blocked: () => super.isInputBlocked(),
      picker: () => this.picker,
      controlQueue: this.controlQueue,
      submitDirect: (command, signal) =>
        writeQueuedInput(
          ownership.automated,
          command,
          "command",
          {
            ...this.pasteGuard,
            blocked: () => isCallerInputIntervention(signal.reason) || this.queuedInputBlocked(),
          },
          signal,
        ),
    });
  }
  /** Every queued writer also holds on a model dialog that outlived its cleanup (C-API-55). */
  protected override isInputBlocked(): boolean {
    return super.isInputBlocked() || this.commands.blocksInput();
  }
  /** Ordinary queued text and attachments cannot drive a model dialog that they did not open. */
  protected queuedInputBlocked(): boolean {
    return this.isInputBlocked() || this.commands.foreignPickerHoldsInput();
  }
  sendPrompt(prompt: string, options?: SendPromptOptions): Promise<void> {
    const target = resolvePromptTarget(options?.inputTarget, this.everReady);
    return this.enqueue(prompt, target, options);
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
  protected abstract attachImages(paths: readonly string[], signal: AbortSignal): Promise<void>;
  /** Re-apply a resize that was held during startup (a best-effort restore). */
  protected restoreHeldSize(size: TerminalSize): void {
    void restoreHeldResize(this.pty, this.terminal, size);
  }
  protected shouldCaptureApiPrompt(_options?: SendOptions): boolean {
    return true;
  }
  private enqueue(input: string, resolution: Resolution, options?: SendOptions) {
    try {
      assertStopInput(this);
    } catch (error) {
      return Promise.reject(submissionTimeout(toError(error), "none"));
    }
    if ("error" in resolution) return this.inSession(() => Promise.reject(resolution.error));
    const { kind } = resolution;
    const ledger = this.promptSubmissions;
    const attempt = submissionAttempt(this)?.beforeEnter;
    const { sendId, receipt, follow } = this.openDelivery(options);
    const attribution = this.shouldCaptureApiPrompt(options)
      ? ledger?.captureCaller({ text: input, beforeEnter: attempt, sendId, kind, receipt })
      : undefined;
    const beforeEnter = this.stopCompletion.captureCallerEnter(this, attribution ?? attempt);
    const control = { ...submissionControlOptions(options), ...(beforeEnter && { beforeEnter }) };
    const driver = (paths: readonly string[], signal: AbortSignal) => {
      ledger?.revoke();
      return this.attachImages(paths, signal);
    };
    const send = (attach?: AttachTask) => this.controlQueue.send(input, kind, attach, control);
    const budget = sessionImageBudget(this);
    // Materialize byte images only after their attach step can write (C-API-28/44).
    const writable = (signal: AbortSignal) =>
      waitUntilAttachSafe(this.automatedTerminal, this.pasteGuard.blocked, signal);
    return follow(
      this.inSession(() => enqueueSubmission(options?.images, driver, send, budget, writable)),
    );
  }
}

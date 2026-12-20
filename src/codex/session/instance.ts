/** Live Codex session API and lifecycle (PRD §5.7, §7A and §9). */
import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import type { HookObservation } from "../../core/hook-observation.ts";
import type { ModelPickerSpec } from "../../core/models/picker.ts";
import { sessionWaitForActivity, sessionWaitForStatus } from "../../core/session-wait.ts";
import { deliverFrameWarnings } from "../../core/startup/frame.ts";
import type { TerminalReplayBuffer } from "../../core/terminal-replay.ts";
import type { TurnStateWatcher } from "../../core/turn-state.ts";
import type { ElwoodSessionStatus, ElwoodWarningEvent, TerminalSize } from "../../core/types.ts";
import { emitSessionWarningsWithRejectionHandling } from "../../core/warnings/session.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import { PtyExitLatch } from "../../pty/exit-latch.ts";
import type { PtyProcess } from "../../pty/types.ts";
import type { PersistedLoopDefinition } from "../../state/loop-store.ts";
import type { SessionRuntime } from "../../state/runtime-paths.ts";
import { type SessionRecord, updateSessionResumeId } from "../../state/store.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { registerCodexTurnReaders } from "../accepted-turn.ts";
import type { CodexModelConfig } from "../config/default-model.ts";
import type { CodexHookEvent, CodexHookEventFor } from "../hooks/index.ts";
import { attachCodexImages } from "../images/attach.ts";
import { normalizeCodexPastedPayload } from "../input-text.ts";
import { codexModelOptions } from "../models/options.ts";
import { codexSessionQuestions } from "../questions/session.ts";
import type { CodexTranscriptWatcher } from "../transcript/index.ts";
import type { CodexTrustBootstrap } from "../workspace-trust/bootstrap-size.ts";
import type { CodexApprovals } from "./approval/index.ts";
import type { CodexHookBridge } from "./bridge.ts";
import { stopCodexRuntime } from "./cleanup.ts";
import { switchCodexModel } from "./config-switch.ts";
import type { CodexSessionDialogs } from "./dialogs.ts";
import { observeCodexInitialReady } from "./initial-ready.ts";
import { sessionModelPicker } from "./model-picker.ts";
import { CodexPromptSession } from "./prompt-session.ts";
import { bindCodexRolloutLocator } from "./rollout-locator.ts";
import { codexStartupExitError } from "./startup-exit.ts";
import { CodexTurnCommit } from "./turn-commit.ts";
import type { CodexEventHandler, CodexEventMap, CodexEventName, CodexSessionApi } from "./types.ts";
import { clipboardRestoreFailedWarning } from "./warnings.ts";

export class CodexSessionImpl extends CodexPromptSession implements CodexSessionApi {
  approvals?: CodexApprovals;
  protected override beforeInterruptEscape = this.inputConfirmation.revokeUncheckedRecovery;
  protected override promptNormalizer() {
    return normalizeCodexPastedPayload;
  }
  override async listModels(options?: { readonly timeoutMs?: number }) {
    return codexModelOptions(await super.listModels(options));
  }
  protected readonly picker: ModelPickerSpec;
  private readonly bridge: CodexHookBridge;
  private readonly emitter: TypedEmitter<CodexEventMap>;
  private readonly transcriptWatcher: CodexTranscriptWatcher | undefined;
  readonly rolloutLocator: ReturnType<typeof bindCodexRolloutLocator>;
  private onInitialReady: (() => void) | undefined;
  private hookReadyObservation: HookObservation | undefined;
  private readonly cliExit = new PtyExitLatch(this.pty);
  private readonly modelConfig: CodexModelConfig;
  private readonly trustBootstrap: CodexTrustBootstrap | undefined;
  private liveNativeSessionId?: string;
  readonly rootNativeSessionId = () => this.liveNativeSessionId ?? this.record.codex.resumeId;
  private readonly dialogs: CodexSessionDialogs;
  readonly turnCommit: CodexTurnCommit;
  protected readonly renderedTurn: TurnStateWatcher;
  constructor(
    record: SessionRecord,
    stateDir: string,
    runtime: SessionRuntime,
    pty: PtyProcess,
    terminal: ElwoodTerminal,
    bridge: CodexHookBridge,
    emitter: TypedEmitter<CodexEventMap>,
    terminalReplay: TerminalReplayBuffer,
    transcriptWatcher: CodexTranscriptWatcher | undefined,
    loopDefinitions: readonly PersistedLoopDefinition[],
    modelConfig: CodexModelConfig,
    dialogs: CodexSessionDialogs,
    renderedTurn: TurnStateWatcher,
    trustBootstrap?: CodexTrustBootstrap,
  ) {
    super(
      "codex",
      record,
      stateDir,
      runtime,
      pty,
      terminal,
      emitter,
      terminalReplay,
      loopDefinitions,
    );
    registerCodexTurnReaders(this);
    const sessionId = this.elwoodSessionId;
    this.configureQuestions((registry) => codexSessionQuestions(registry, sessionId, emitter));
    this.bridge = bridge;
    this.emitter = emitter;
    this.transcriptWatcher = transcriptWatcher;
    this.rolloutLocator = bindCodexRolloutLocator(
      { sessionDir: runtime.sessionDir, elwoodSessionId: sessionId },
      runtime.stateOwnership,
    );
    this.turnCommit = new CodexTurnCommit(() => transcriptWatcher?.poll(), this.cliExit, this);
    this.modelConfig = modelConfig;
    this.trustBootstrap = trustBootstrap;
    this.picker = sessionModelPicker(terminal, modelConfig, runtime, this.rootNativeSessionId);
    this.dialogs = dialogs;
    this.renderedTurn = renderedTurn;
  }
  on<E extends CodexEventName>(event: E, handler: CodexEventHandler<E>) {
    const added = this.emitter.listen(event, handler);
    if (event === "dialog" && added)
      this.dialogs.listenerAdded(handler as CodexEventHandler<"dialog">);
    this.replayFor(event as string, handler);
    return () => this.off(event, handler);
  }
  readonly listDialogs = () => this.dialogs.list();
  readonly answerDialog: CodexSessionApi["answerDialog"] = (requestId, choiceId, options) =>
    this.dialogs.answerDialog(requestId, choiceId, options);
  override setModel(id: string, options?: { readonly timeoutMs?: number }): Promise<void> {
    const session = {
      elwoodSessionId: this.elwoodSessionId,
      resolveConfigPath: this.modelConfig.resolveConfigPath,
      waitForCliExit: () =>
        this.closing.signal.aborted ? this.cliExit.within(5_000, { unref: true }) : undefined,
      emitWarnings: (warnings: readonly ElwoodWarningEvent[]) => this.emitWarnings(warnings),
    };
    return super.setModel(id, options, (flow, signal) => switchCodexModel(session, flow, signal));
  }
  off<E extends CodexEventName>(event: E, handler: CodexEventHandler<E>): void {
    this.emitter.off(event, handler);
    if (event === "dialog") this.dialogs.listenerRemoved(handler as CodexEventHandler<"dialog">);
  }
  override resize(size: TerminalSize): Promise<void> {
    const bootstrap = this.closing.signal.aborted ? undefined : this.trustBootstrap;
    return super.resize(bootstrap?.fitRequestedResize(size) ?? size);
  }
  completeInitialReady(): void {
    observeCodexInitialReady(
      this.emitter,
      this.elwoodSessionId,
      () => this.advanceInitialReady(),
      this.hookReadyObservation,
    );
  }
  waitForStatus(match: (status: ElwoodSessionStatus) => boolean, timeoutMs?: number) {
    return sessionWaitForStatus(this, match, timeoutMs, () => codexStartupExitError(this));
  }
  waitForActivity(match: (event: ElwoodActivityEvent) => boolean, timeoutMs?: number) {
    return sessionWaitForActivity(this, match, timeoutMs);
  }
  private readonly warnOnRestore = () =>
    this.emitWarnings([clipboardRestoreFailedWarning(this.elwoodSessionId)]);
  protected attachImages: CodexPromptSession["attachImages"] = (paths, signal, guard, chips) =>
    attachCodexImages(this.automatedTerminal, paths, signal, guard, this.warnOnRestore, chips);
  captureSessionStartMetadata(event: CodexHookEventFor<"SessionStart">, observer: HookObservation) {
    const { session_id: nativeSessionId, transcript_path: path } = event;
    if (!this.acceptsRolloutSession(nativeSessionId)) return;
    this.liveNativeSessionId = nativeSessionId; // Live ownership survives persistence failure.
    if (!this.record.codex.resumeId)
      observer.run("lifecycle", () =>
        this.persist(updateSessionResumeId(this.record, "codex", nativeSessionId)),
      );
    deliverFrameWarnings(this, this.rolloutLocator.observe(nativeSessionId, path));
  }
  setInitialReadyHook(fire: () => void): void {
    this.onInitialReady = fire;
  }
  markInitialReadyFromHook(observation: HookObservation): void {
    const previous = this.hookReadyObservation;
    this.hookReadyObservation = observation;
    try {
      this.onInitialReady?.();
    } finally {
      this.hookReadyObservation = previous;
    }
  }
  observeTranscript(event: CodexHookEvent, malformedPath: boolean): void {
    const path = (malformedPath ? "" : event.transcript_path) ?? ""; // Malformed paths warn EINVAL.
    if (!((malformedPath || path) && this.acceptsRolloutSession(event.session_id))) return;
    const fallback = event.hook_event_name === "SessionStart" ? event.session_id : undefined;
    this.transcriptWatcher?.observe(path, this.rootNativeSessionId() ?? fallback);
  }
  override stop(): Promise<void> {
    this.closing.abort();
    this.loops.pause();
    return this.turnCommit.beforeShutdown(() => super.stop());
  }
  override teardown(): Promise<void> {
    this.closing.abort();
    this.loops.prepareClear();
    return this.turnCommit.beforeShutdown(() => super.teardown());
  }
  override readonly scanTranscript = (): void => this.transcriptWatcher?.scan();
  override emitWarnings(warnings: readonly ElwoodWarningEvent[]): void {
    emitSessionWarningsWithRejectionHandling(warnings, this.emitter);
  }
  protected async stopRuntime(): Promise<void> {
    await stopCodexRuntime(this.bridge, this.transcriptWatcher, this.terminal, this.pty);
  }
}

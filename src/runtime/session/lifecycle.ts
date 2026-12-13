/** Session lifetime, input holds and cleanup (PRD §5/§8/§9). */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import type { ControlQueue } from "../../core/control-queue/index.ts";
import type { NativeComposerInput, PasteGuard } from "../../core/input/index.ts";
import { registerPrivateOutputSecrets } from "../../core/private-output-secrets.ts";
import type { TerminalReplayBuffer } from "../../core/terminal-replay.ts";
import type { ElwoodSessionStatus, ElwoodWarningEvent } from "../../core/types.ts";
import type { PtyProcess } from "../../pty/types.ts";
import type { PersistedLoopDefinition } from "../../state/loop-store.ts";
import type { SessionRuntime } from "../../state/runtime-paths.ts";
import { type SessionRecord, writeSessionRecord } from "../../state/store.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { advanceInitialReady } from "../readiness/advance.ts";
import { CleanupLatch } from "../shutdown/cleanup-latch.ts";
import type { StatusDecision, StatusEvidenceKind } from "../status-evidence.ts";
import { SessionLoops } from "./loops.ts";
import { bindSessionControl } from "./native-submission.ts";
import { closingController, runSessionOperation } from "./not-running.ts";
import type { PromptNormalizer, PromptSubmissions } from "./prompt-submissions/index.ts";
import { SessionReapPolicy } from "./reap.ts";
import type { SessionInputOwnership } from "./session-input.ts";
import { SessionShutdownBinding } from "./shutdown-binding.ts";
import { createSessionStatusEngine, type SessionStatusEmitter } from "./status-wiring.ts";
import { StopCompletion } from "./stop-completion.ts";
import { SubmissionLedger } from "./submission-ledger.ts";
import { blocksSessionInput } from "./unchecked-startup.ts";
export abstract class SessionLifecycle {
  protected record: SessionRecord;
  readonly terminal: ElwoodTerminal;
  protected readonly automatedTerminal: ElwoodTerminal;
  protected readonly pty: PtyProcess;
  protected readonly loops: SessionLoops;
  protected readonly controlQueue: ControlQueue;
  readonly submissionLedger = new SubmissionLedger();
  readonly stopCompletion = new StopCompletion(this, this.submissionLedger);
  readonly promptSubmissions: PromptSubmissions | undefined;
  protected readonly firstReadiness = new AbortController();
  get everReady(): boolean {
    return this.firstReadiness.signal.aborted;
  }
  private initialReadinessHold: import("../readiness/gate.ts").InitialReadinessHold | undefined;
  permissionAttention?: import("./permission-attention.ts").PermissionAttention;
  inputBlocking = false;
  unrecognizedStartupOnly?: boolean;
  automationInputBlocking = false;
  readonly closing = closingController(() => this.controlQueue.close());
  protected readonly persist: (record: SessionRecord) => void;
  private readonly reapPolicy: SessionReapPolicy;
  private readonly terminalReplay: TerminalReplayBuffer;
  private readonly cleanupLatch = new CleanupLatch(() => this.stopRuntime());
  private readonly shutdown: SessionShutdownBinding;
  protected readonly statusEngine: ReturnType<typeof createSessionStatusEngine>;
  protected readonly pasteGuard: PasteGuard;
  protected abstract promptNormalizer(): PromptNormalizer; // Called before subclass initialization.
  protected constructor(
    agent: ElwoodAgentKind,
    record: SessionRecord,
    stateDir: string,
    runtime: SessionRuntime,
    pty: PtyProcess,
    input: SessionInputOwnership,
    statusEvents: SessionStatusEmitter,
    terminalReplay: TerminalReplayBuffer,
    loopDefinitions: readonly PersistedLoopDefinition[],
  ) {
    registerPrivateOutputSecrets(this, [runtime.bridgeToken]);
    this.record = record;
    this.persist = (next) => {
      writeSessionRecord(next, runtime.sessionDir, runtime.stateOwnership.persistFile);
      this.record = next; // Publish only after persistence.
    };
    this.pty = pty;
    this.terminal = input.caller;
    this.automatedTerminal = input.automated;
    this.terminalReplay = terminalReplay;
    this.reapPolicy = new SessionReapPolicy(agent, record.elwoodSessionId, pty.pid);
    const controls = bindSessionControl(this, input, statusEvents, {
      agent,
      emitWarnings: (warnings) => this.emitWarnings(warnings),
      resumed: record[agent].resumeId !== undefined,
      promptNormalizer: this.promptNormalizer(),
      composer: () => this.composerInput,
      blocked: (uncheckedStartup) => this.queuedInputBlocked(uncheckedStartup),
      readEmpty: () => this.emptyComposerFrame(),
      turnStarted: (origin) => {
        this.loops.turnStarted(origin);
        this.submitEvidence("caller_submitted");
      },
    });
    this.controlQueue = controls.controlQueue;
    this.pasteGuard = controls.pasteGuard;
    this.promptSubmissions = controls.promptSubmissions;
    this.loops = new SessionLoops({
      stateDir,
      elwoodSessionId: record.elwoodSessionId,
      definitions: loopDefinitions,
      ownership: runtime.stateOwnership,
      queue: this.controlQueue,
      emitter: statusEvents,
    });
    this.statusEngine = createSessionStatusEngine({
      agent,
      elwoodSessionId: record.elwoodSessionId,
      emitter: statusEvents,
      queue: this.controlQueue,
      loops: this.loops,
      markReady: () => {
        this.firstReadiness.abort();
        this.promptSubmissions?.endTurn();
      },
      cleanup: () => this.cleanupLatch.float(),
    });
    this.shutdown = new SessionShutdownBinding({
      pty,
      stateDir,
      runtime,
      reapPolicy: this.reapPolicy,
      loops: this.loops,
      elwoodSessionId: () => this.elwoodSessionId,
      status: () => this.status,
      cleanupRuntime: () => this.cleanupRuntime(),
      submitEvidence: (kind) => void this.submitEvidence(kind),
    });
  }
  get elwoodSessionId(): string {
    return this.record.elwoodSessionId;
  }
  get cwd(): string {
    return this.record.cwd;
  }
  get status(): ElwoodSessionStatus {
    return this.statusEngine.status;
  }
  stop(): Promise<void> {
    this.closing.abort();
    return this.shutdown.stop();
  }
  kill(): Promise<void> {
    this.closing.abort();
    return this.shutdown.kill();
  }
  teardown(): Promise<void> {
    this.closing.abort();
    return this.shutdown.teardown();
  }
  readonly startLoops = () => this.loops.start();
  readonly startupCleanupResources = (cancelReadiness: () => void) =>
    this.shutdown.startupCleanupResources(() => this.closing.abort(), cancelReadiness);
  protected isInputBlocked(uncheckedStartup?: boolean): boolean {
    return blocksSessionInput(this, this.initialReadinessHold, uncheckedStartup);
  }
  bindInitialReadinessHold(hold: import("../readiness/gate.ts").InitialReadinessHold): void {
    this.initialReadinessHold = hold;
    this.controlQueue.addInputTargetWatch(hold.watchInputTarget, hold);
  }
  submitEvidence(kind: StatusEvidenceKind, workingVisible = false, cause?: string): StatusDecision {
    const hold = this.everReady ? undefined : this.initialReadinessHold;
    const automationOrClosing = this.automationInputBlocking || this.closing.signal.aborted;
    const inputBlocked = automationOrClosing || hold?.holdsReadiness() === true;
    const reason = cause ?? this.initialReadinessHold?.statusCause(kind);
    return this.statusEngine.submit(kind, { inputBlocked, workingVisible, cause: reason });
  }
  submitExit(): StatusDecision {
    this.closing.abort();
    const evidence = this.shutdown.exitEvidence();
    try {
      return this.statusEngine.submit(evidence);
    } finally {
      this.shutdown.completeExitFinalization();
      const warning = evidence === "terminal_exited" ? this.reapPolicy.bestEffort() : undefined;
      if (warning) this.emitWarnings([warning]);
    }
  }
  readonly beginExitFinalization = () => this.shutdown.beginExitFinalization();
  readonly statusDecisions = (): readonly StatusDecision[] => this.statusEngine.decisions();
  protected abstract emptyComposerFrame(): object | undefined;
  protected abstract readonly composerInput: NativeComposerInput;
  protected abstract queuedInputBlocked(uncheckedStartup?: boolean): boolean;
  protected abstract stopRuntime(): Promise<void>;
  protected abstract emitWarnings(warnings: readonly ElwoodWarningEvent[]): void;
  protected replayFor(event: string, handler: (event: never) => unknown): void {
    this.terminalReplay.replayFor(event, handler);
  }
  protected inSession<T>(work: () => Promise<T> | T, allowTerminal = false): Promise<T> {
    return runSessionOperation(this.record.adapter, this.status, work, allowTerminal);
  }
  protected cleanupRuntime(): Promise<void> {
    this.closing.abort();
    return this.cleanupLatch.attempt();
  }
  protected advanceInitialReady(): void {
    advanceInitialReady({
      agent: this.record.adapter,
      elwoodSessionId: this.elwoodSessionId,
      submitInitialReady: () => this.submitEvidence("initial_ready"),
      markReady: () => this.controlQueue.markReady(),
      emitWarnings: (warnings) => this.emitWarnings(warnings),
    });
  }
}

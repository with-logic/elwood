/** Builds a live CodexSessionApi from a record + runtime. Implements PRD §5.5, §5.6, §5.7, §7A, §8, §9. */
import { startHookBridge } from "../../bridge/start.ts";
import { BashPermissionCalls } from "../../core/activity/permission-call.ts";
import { emitSettledStartupOutcomes as emitSettledStartup } from "../../core/startup/write.ts";
import { TerminalReplayBuffer } from "../../core/terminal-replay.ts";
import { TypedEmitter } from "../../events/emitter.ts";
import type { PtyExit } from "../../pty/types.ts";
import { loadRuntimeLoopDefinitions as loadLoops } from "../../runtime/loop-restore.ts";
import { createSessionFrameObserver } from "../../runtime/session/frames.ts";
import { withAutomatedInput } from "../../runtime/session/session-input.ts";
import { bindStartupLifetime } from "../../runtime/session/startup-lifetime.ts";
import { assertStartupThenRelease, createStartupBuffer } from "../../runtime/startup/buffer.ts";
import { cleanupStartupResources, guardStartupRegion } from "../../runtime/startup/cleanup.ts";
import { secureMkdir } from "../../state/files.ts";
import { writeSessionRecord } from "../../state/store.ts";
import * as cursor from "../../terminal/cursor.ts";
import { attachPtyTerminal } from "../../terminal/headless.ts";
import { spawnCodexPty } from "../pty.ts";
import { liveCodexAttentionClearance, liveCodexClearance } from "../screen/live-clearance.ts";
import { CodexStartupPromptResponder } from "../startup-prompts.ts";
import { guardedCodexAutomationWrite } from "../update-prompt.ts";
import { restoreCodexTrustSize } from "../workspace-trust/bootstrap-size.ts";
import { codexWorkspaceTrust } from "../workspace-trust/hooks.ts";
import { bindCodexTurnObservers } from "./approval/index.ts";
import { currentCodexHookBridgeFactory } from "./bridge.ts";
import type { BuildCodexSessionInput } from "./build-input.ts";
import { reportCallerInput } from "./caller-input.ts";
import { CodexSessionDialogs } from "./dialogs.ts";
import { codexFrameObservers } from "./frame-observers.ts";
import { buildCodexHookErrorHandler, dispatchHook, registerInitialHooks } from "./hooks.ts";
import { CodexSessionImpl } from "./instance.ts";
import { createCodexReadinessGate } from "./readiness.ts";
import { writeCodexRuntimeFiles } from "./runtime.ts";
import { codexPreReadyExitMessage, finishCodexExit } from "./startup-exit.ts";
import { createCodexStartupWarningGate } from "./startup-warnings.ts";
import { bindCodexQuotaStats } from "./stats.ts";
import { createCodexTranscriptWatcher as wireTranscript } from "./transcript.ts";
import type { CodexEventMap } from "./types.ts";
import { emitUpdateAttention } from "./update-attention.ts";
export async function buildCodexSession(input: BuildCodexSessionInput): Promise<CodexSessionImpl> {
  const { record, stateDir, runtime, options, resumed, preflightWarnings } = input;
  const { elwoodSessionId } = record;
  secureMkdir(runtime.sessionDir);
  const { readFile, publishFile: writeFile } = runtime.stateOwnership;
  writeSessionRecord(record, runtime.sessionDir, writeFile);
  const loops = resumed ? loadLoops(stateDir, elwoodSessionId, { readFile, writeFile }) : [];
  writeCodexRuntimeFiles(runtime);
  const emitter = new TypedEmitter<CodexEventMap>();
  registerInitialHooks(emitter, options.hooks);
  let session: CodexSessionImpl | undefined;
  const getSession = () => session;
  const warnGate = createCodexStartupWarningGate(
    getSession,
    () => promptResponder.closingSignal.aborted,
    (deliver) => wired.duringDelivery(deliver),
  );
  const wired = wireTranscript(elwoodSessionId, emitter, () => warnGate, getSession);
  const { watcher: transcriptWatcher, flushPendingWarnings, finishSafely } = wired;
  const bashPermissionCalls = new BashPermissionCalls("codex");
  const bridge = currentCodexHookBridgeFactory()(
    runtime.socketPath,
    runtime.bridgeToken,
    record.elwoodSessionId,
    async (hook) => dispatchHook(hook, emitter, options, record, session, bashPermissionCalls),
    buildCodexHookErrorHandler(record, emitter, getSession),
  );
  await startHookBridge(bridge, runtime.socketPath);
  const launched = await spawnCodexPty(record, runtime, options, () =>
    wired.seedResume(runtime, record.codex.resumeId, options.reasoningEffort !== undefined),
  ).catch(async (error: unknown) => {
    await cleanupStartupResources({ bridge });
    throw error;
  });
  const { pty, modelConfig } = launched;
  const startupOutput = createStartupBuffer({ source: pty, directory: options.launchDirectory });
  const autotrust = options.autotrust ?? false;
  const clearance = liveCodexClearance(() => terminal);
  const attentionClearance = liveCodexAttentionClearance(() => terminal);
  const workspaceTrust = codexWorkspaceTrust(elwoodSessionId, () => terminal, launched, warnGate);
  const send = (keys: string) => withAutomatedInput(terminal, () => callerInput.automation(keys));
  const dialogs: CodexSessionDialogs = new CodexSessionDialogs({
    elwoodSessionId,
    evidence: launched.trustEvidence,
    terminal: () => terminal,
    humanOwnedPrompt: () => promptResponder.humanOwnedPrompt,
    clearance,
    emitter,
    manualTrust: !autotrust,
    write: send,
    isLive: () => session?.closing.signal.aborted === false,
    reportFailure: () => frameObserver.reportFailure(),
    answerUpdate: (proof) => promptResponder.updates.answer(proof),
  });
  let observedExit: PtyExit | undefined;
  const terminalReplay = new TerminalReplayBuffer(elwoodSessionId);
  terminalReplay.captureStartupAttention(emitter);
  const onReady = () => {
    dialogs.endStartup();
    workspaceTrust.prelude.end();
    observers.turn.arm(resumed); // resume arms in settling mode (no phantom replay turn)
    restoreCodexTrustSize(launched.trustBootstrap, pty, terminal, elwoodSessionId, warnGate);
    session?.completeInitialReady(); // shared anti-starvation ready boundary (C-API-42)
  };
  const readiness = createCodexReadinessGate(onReady, input, warnGate, emitter, launched);
  const startupExitLine = () => readiness.startupExitLine(terminal);
  const exitMessage = (exit: PtyExit) => codexPreReadyExitMessage(exit.exitCode, startupExitLine());
  const observers = codexFrameObservers(emitter, elwoodSessionId, autotrust, clearance, () =>
    cursor.cachedLiveSnapshot(terminal),
  );
  const frameObserver = createSessionFrameObserver(
    { ...observers, warnings: warnGate },
    getSession,
    () => promptResponder,
    readiness,
    (text) => clearance(text) || (session?.everReady === true && attentionClearance(text)),
  );
  const promptResponder = new CodexStartupPromptResponder(
    record.elwoodSessionId,
    autotrust,
    () => dialogs.trust.reconcileAfter(frameObserver.refresh),
    clearance,
    () => activeSession.inputBlocking || activeSession.automationInputBlocking,
    { ...workspaceTrust, onTakeover: dialogs.trust.refreshAfterWorkspaceTrustTakeover },
  );
  const terminal = attachPtyTerminal(
    launched.startupSize,
    pty,
    (data, rendered, freshPaint, printed) => {
      dialogs.trust.recordConfirmation();
      if (data !== undefined) terminalReplay.push(data);
      const { text } = readiness.observeFrame(rendered, { freshPaint, fromPty: Boolean(data) });
      const frame = { text, cols: cursor.ptyDrawnCols(rendered), title: rendered.title };
      const read = () => cursor.cachedLiveSnapshot(rendered).text;
      const { closingSignal } = promptResponder;
      const guard = guardedCodexAutomationWrite(rendered, send, read, closingSignal);
      const trustRead = () => cursor.settledLiveSnapshot(rendered)?.text;
      const resizeGeneration = cursor.repaintGeneration(rendered);
      const paint = { drawn: freshPaint, resizeGeneration, printed };
      const result = promptResponder.handle(frame.text, send, read, guard, trustRead, paint);
      warnGate.emitWarnings(result.warnings);
      emitSettledStartup(emitter, "codex", record.elwoodSessionId, result.outcomes, warnGate);
      dialogs.trust.reconcileAfter(() => frameObserver.observe(frame));
      dialogs.update.observe(result.outcomes);
      emitUpdateAttention(emitter, record.elwoodSessionId, result.updateGeneration);
      if (data !== undefined) emitter.emit("terminal:data", { elwoodSessionId, data });
    },
  );
  const callerInput = reportCallerInput(terminal, () => promptResponder.endStartup(), resumed);
  session = new CodexSessionImpl(
    record,
    stateDir,
    runtime,
    pty,
    callerInput.terminal,
    bridge,
    emitter,
    terminalReplay,
    transcriptWatcher,
    loops,
    modelConfig,
    dialogs,
    observers.turn,
    launched.trustBootstrap,
  );
  session.setQuestionRenderObserverFailureReporter(frameObserver.reportFailure);
  bindCodexQuotaStats(session, emitter);
  const activeSession = bindCodexTurnObservers(session, observers);
  dialogs.bind(terminal, activeSession.closing.signal);
  bindStartupLifetime(activeSession, promptResponder, readiness, options.inputTargetTimeout);
  frameObserver.refresh();
  const sessionCleanup = activeSession.startupCleanupResources(readiness.ready.cancel);
  await guardStartupRegion(
    async () => {
      activeSession.startLoops();
      flushPendingWarnings(); // inside the guard: a throwing sink tears down, not leaks (§5.4/§9.4)
      activeSession.setInitialReadyHook(() => readiness.ready.mark());
      readiness.ready.replay();
      pty.onExit((exit) => {
        if (observedExit) return;
        observedExit = exit;
        dialogs.trust.nativeExit(exit);
        activeSession.beginExitFinalization();
        activeSession.closing.abort();
        const finalize = () => finishCodexExit(activeSession, exit, startupExitLine, emitter);
        finishSafely(() => warnGate.afterDelivery(finalize));
      });
      await assertStartupThenRelease("codex", startupOutput, () => observedExit, exitMessage);
      activeSession.submitEvidence("startup_usable");
      frameObserver.blockOnceLive(activeSession);
      input.activate();
      transcriptWatcher.startSeededResume();
      warnGate.emitWarnings(activeSession.rolloutLocator.onLaunchCommitted());
    },
    { ...sessionCleanup, bridge, terminal, after: () => transcriptWatcher.stop() },
  );
  warnGate.emitWarnings(preflightWarnings);
  warnGate.openAfterReturn();
  terminalReplay.releaseStartupAttentionAfterReturn();
  return session;
}

/** Bind physical submissions and native idle evidence to a live session (PRD §5.8/§5.9). */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import { ControlQueue, type ControlSubmitMode } from "../../core/control-queue/index.ts";
import type { AdmitOperation, ControlSubmitter } from "../../core/control-queue/types.ts";
import {
  type NativeComposerInput,
  type PasteGuard,
  queuedInputSubmitter,
} from "../../core/input/index.ts";
import type { BeforePasteEnter, PasteConfirmation } from "../../core/input/paste-guard.ts";
import { personaInputBoundary } from "../../core/persona.ts";
import { reserveLoopSubmission } from "../../core/simple/loop-boundary.ts";
import { registerTurnLoopHold } from "../../core/simple/loop-hold.ts";
import { registerNativeIdle } from "../../core/simple/native-idle.ts";
import { observeOwnedLoop } from "../../core/simple/owned-loop.ts";
import { nativeTurnReader } from "../../core/simple/submission-context.ts";
import type { ElwoodWarningEvent } from "../../core/types.ts";
import { pasteRecoveryFailedWarning } from "../../core/warnings/paste-recovery.ts";
import type { SessionLifecycle } from "./lifecycle.ts";
import { bindInputTargetWarning, bindLiveInputTarget } from "./live-input-target.ts";
import { nativeIdleSource } from "./native-idle-source.ts";
import { notRunningError } from "./not-running.ts";
import { watchSessionPastes } from "./paste-confirmation.ts";
import { PasteSubmissionTracker } from "./paste-submission-tracker.ts";
import { bindPreviousSubmissionGate } from "./previous-submission-gate.ts";
import { type PromptNormalizer, PromptSubmissions } from "./prompt-submissions/index.ts";
import type { SessionInputOwnership } from "./session-input.ts";
import type { SessionStatusEmitter } from "./status-wiring.ts";

function bindNativeInput(
  session: SessionLifecycle,
  events: SessionStatusEmitter,
  input: ReturnType<typeof bindPreviousSubmissionGate>,
) {
  let loopEnter: BeforePasteEnter | undefined;
  const observed = {
    get status() {
      return session.status;
    },
    on: events.on.bind(events),
  };
  const admit: AdmitOperation = (origin, signal, kind) => {
    const ready = personaInputBoundary(session, kind);
    if (ready) return { ready, run: (work) => work() };
    if (origin.kind !== "loop") return undefined;
    const reader = nativeTurnReader(session);
    const reservation = reserveLoopSubmission(session, observed, {
      closing: session.closing.signal,
      admission: signal,
      ...(reader
        ? {
            observe: () => {
              const observer = observeOwnedLoop(session, observed, session.closing.signal, reader);
              loopEnter = observer.beforeEnter;
              return observer;
            },
          }
        : {}),
    });
    return {
      ready: reservation.ready,
      run: async (work) => {
        try {
          await reservation.submit(work);
        } finally {
          loopEnter = undefined;
        }
      },
    };
  };
  const write: ControlSubmitter = (text, mode, signal, submitted, beforeEnter, messageWriteGuard) =>
    input.submit(
      text,
      mode,
      signal,
      submitted,
      (...args) => {
        loopEnter?.(...args);
        beforeEnter?.(...args);
      },
      messageWriteGuard,
    );
  return { admit, submit: write };
}
export function bindSessionControl(
  session: SessionLifecycle & { readonly inputConfirmation?: PasteConfirmation },
  input: SessionInputOwnership,
  events: SessionStatusEmitter,
  options: {
    readonly agent: ElwoodAgentKind;
    readonly emitWarnings: (warnings: readonly ElwoodWarningEvent[]) => void;
    readonly resumed: boolean;
    readonly promptNormalizer: PromptNormalizer;
    readonly blocked: (check?: "unchecked_startup") => boolean;
    readonly composer: () => NativeComposerInput;
    readonly readEmpty: () => object | undefined;
    readonly turnStarted: ConstructorParameters<typeof ControlQueue>[2];
  },
) {
  const { blocked: sessionBlocked, composer } = options;
  const { signal: closing } = session.closing;
  const prompts = options.resumed
    ? undefined
    : new PromptSubmissions(input.caller, closing, options.promptNormalizer);
  const submissions = new PasteSubmissionTracker(events, closing);
  const guard = submissions.createGuard(
    input.caller,
    composer,
    sessionBlocked,
    session.stopCompletion.prepareRenderedReset,
  );
  let startedDuringTurn = false;
  const pasteGuard = watchSessionPastes(
    {
      ...(prompts?.guard(guard) ?? guard),
      onRecoveryFailure: () => {
        if (closing.aborted) return;
        options.emitWarnings([pasteRecoveryFailedWarning(session.elwoodSessionId, options.agent)]);
      },
      blockedForCommand: () => target.blockedForCommand(),
      forwardFirstEnter: (forward, guidance, prepared) => {
        const keepsActiveTurn =
          Boolean(prepared.queuedDraft) ||
          (guidance && startedDuringTurn && session.status === "running");
        const dispatch = () => session.submissionLedger.forwardEnter(forward, keepsActiveTurn);
        const draft = prepared.workingDraft;
        return draft ? target.forwardWorkingEnter(draft, dispatch) : dispatch();
      },
    },
    () => session.inputConfirmation,
  );
  const target = bindLiveInputTarget({
    terminal: input.caller,
    closing,
    composer,
    isInputBlocked: sessionBlocked,
    hasOwnedHold: () =>
      session.automationInputBlocking || session.permissionAttention?.holdsInput === true,
    hasReachedReadiness: () => session.everReady,
    warn: bindInputTargetWarning(session.elwoodSessionId, options.agent, options.emitWarnings),
  });
  const commandGuard = {
    ...pasteGuard,
    beforeCommand: () => {
      target.beginTextWrite();
      pasteGuard.beforeCommand?.();
    },
  } satisfies PasteGuard;
  const guarded = {
    ...commandGuard,
    blocked: target.blocked,
    blockedForPaste: target.blockedForPaste,
    preparePaste: (payload, mode) => {
      target.beginTextWrite();
      if (mode !== "guidance" && mode !== "raw_message") return undefined;
      const staged = composer().prepareWorkingDraft?.(payload);
      return staged && target.prepareWorkingDraft(staged);
    },
  } satisfies PasteGuard;
  const writer = (guard: PasteGuard) => queuedInputSubmitter(input.automated, guard);
  const unchecked = { ...commandGuard, blocked: () => sessionBlocked("unchecked_startup") };
  const overrides: Partial<Record<ControlSubmitMode, ControlSubmitter>> = {
    command: writer(commandGuard),
    forced_prompt: writer({ ...guarded, ...target.forcedPromptGuard }),
    unchecked_prompt: writer({ ...unchecked, preparePaste: guarded.preparePaste }),
  };
  const write = writer(guarded);
  const submit: ControlSubmitter = (...args) => (overrides[args[1]] ?? write)(...args);
  const submissionGate = bindPreviousSubmissionGate(
    input,
    target.isEmpty,
    composer,
    submit,
    closing,
  );
  registerNativeIdle(session, nativeIdleSource(session, options.readEmpty));
  const native = bindNativeInput(session, events, submissionGate);
  const cleanup = input.composerCleanup(
    sessionBlocked,
    closing,
    () => options.readEmpty() ?? composer().workingEmptyFrame?.(),
    prompts?.cleared,
    target.blocked,
    (keys) => options.composer().captureModalEscape?.(keys),
  );
  const controlQueue = new ControlQueue(
    native.submit,
    () => notRunningError(options.agent),
    (origin) => {
      // Sample before the submission callback can move an idle session to running.
      startedDuringTurn = session.status === "running";
      options.turnStarted(origin);
    },
    () => session.status === "running",
    session.stopCompletion.submitted,
    submissionGate.beforeNext(cleanup),
    native.admit,
  );
  controlQueue.watchInputTarget = target.watch;
  controlQueue.waitForInputTarget = target.wait;
  controlQueue.waitForComposerClearance = submissionGate.wait;
  registerTurnLoopHold(session, () => controlQueue.holdLoops());
  const count = () => options.composer().imageChipCount();
  const chips = { count, observeClearance: submissionGate.observeClearance };
  return { controlQueue, controls: { pasteGuard: guarded, chips }, promptSubmissions: prompts };
}

/** Bind physical submissions and native idle evidence to a live session (PRD §5.8/§5.9). */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import { ControlQueue } from "../../core/control-queue/index.ts";
import type { AdmitOperation, ControlSubmitter } from "../../core/control-queue/types.ts";
import { queuedInputSubmitter, type RecoveryComposer } from "../../core/input/index.ts";
import type {
  BeforePasteEnter,
  PasteConfirmation,
  PasteGuard,
} from "../../core/input/paste-guard.ts";
import { personaBoundary } from "../../core/persona.ts";
import { reserveLoopSubmission } from "../../core/simple/loop-boundary.ts";
import { registerTurnLoopHold } from "../../core/simple/loop-hold.ts";
import { registerNativeIdle } from "../../core/simple/native-idle.ts";
import { observeOwnedLoop } from "../../core/simple/owned-loop.ts";
import { nativeTurnReader } from "../../core/simple/submission-context.ts";
import type { ElwoodWarningEvent } from "../../core/types.ts";
import { pasteRecoveryFailedWarning } from "../../core/warnings/paste-recovery.ts";
import { screenUnrecognizedWarning } from "../../core/warnings/screen.ts";
import type { SessionLifecycle } from "./lifecycle.ts";
import { bindLiveInputTarget } from "./live-input-target.ts";
import { nativeIdleSource } from "./native-idle-source.ts";
import { notRunningError } from "./not-running.ts";
import { watchSessionPastes } from "./paste-confirmation.ts";
import { PasteSubmissionTracker } from "./paste-submission-tracker.ts";
import type { PromptNormalizer } from "./prompt-submissions/draft.ts";
import { PromptSubmissions } from "./prompt-submissions/index.ts";
import { bindRawDraftClearance } from "./raw-draft-clearance.ts";
import type { SessionInputOwnership } from "./session-input.ts";
import type { SessionStatusEmitter } from "./status-wiring.ts";

export function bindNativeInput(
  session: SessionLifecycle,
  events: SessionStatusEmitter,
  readEmpty: () => object | undefined,
  input: ReturnType<typeof bindRawDraftClearance>,
) {
  let loopEnter: BeforePasteEnter | undefined;
  const observed = {
    get status() {
      return session.status;
    },
    on: events.on.bind(events),
  };
  registerNativeIdle(session, nativeIdleSource(session, readEmpty));
  const admit: AdmitOperation = (origin, signal, kind) => {
    if (kind === "raw_message") {
      const ready = personaBoundary(session);
      if (ready) return { ready, run: (work) => work() };
    }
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
  return { admit, submit: write, readEmpty };
}
/** Create the queue and its input observers before installing any session listeners. */
export function bindSessionControl(
  session: SessionLifecycle & { readonly inputConfirmation?: PasteConfirmation },
  input: SessionInputOwnership,
  events: SessionStatusEmitter,
  options: {
    readonly agent: ElwoodAgentKind;
    readonly emitWarnings: (warnings: readonly ElwoodWarningEvent[]) => void;
    readonly resumed: boolean;
    readonly promptNormalizer: PromptNormalizer;
    readonly blocked: () => boolean;
    readonly composer: () => RecoveryComposer;
    readonly readEmpty: () => object | undefined;
    readonly turnStarted: ConstructorParameters<typeof ControlQueue>[2];
  },
) {
  const closing = session.closing.signal;
  const prompts = options.resumed
    ? undefined
    : new PromptSubmissions(input.caller, closing, options.promptNormalizer);
  const submissions = new PasteSubmissionTracker(events, closing);
  const guard = submissions.createGuard(
    input.caller,
    options.composer,
    options.blocked,
    session.stopCompletion.prepareRenderedReset,
  );
  const onRecoveryFailure = () => {
    if (!closing.aborted)
      options.emitWarnings([pasteRecoveryFailedWarning(session.elwoodSessionId, options.agent)]);
  };
  let startedDuringTurn = false;
  const pasteGuard = watchSessionPastes(
    {
      ...(prompts?.guard(guard) ?? guard),
      onRecoveryFailure,
      blockedForCommand: () => target.blockedForCommand(),
      forwardFirstEnter: (forward, guidance, prepared) => {
        const steersActiveTurn = guidance && startedDuringTurn && session.status === "running";
        const dispatch = steersActiveTurn
          ? forward
          : () => session.submissionLedger.forwardEnter(forward);
        const draft = prepared.workingDraft;
        return draft ? target.forwardWorkingEnter(draft, dispatch) : dispatch();
      },
    },
    () => session.inputConfirmation,
  );
  const target = bindLiveInputTarget({
    terminal: input.caller,
    closing,
    composer: options.composer,
    isInputBlocked: options.blocked,
    hasOwnedHold: () =>
      session.automationInputBlocking || session.permissionAttention?.holdsInput === true,
    hasReachedReadiness: () => session.everReady,
    warn: () =>
      options.emitWarnings([
        screenUnrecognizedWarning(session.elwoodSessionId, options.agent, "input_target"),
      ]),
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
    observePaste: (payload, empty, guidance, prepared) => {
      target.beginTextWrite();
      const staged = guidance ? options.composer().prepareWorkingDraft?.(payload) : undefined;
      if (prepared && staged) prepared.workingDraft = target.prepareWorkingDraft(staged);
      return pasteGuard.observePaste?.(payload, empty, guidance, prepared);
    },
  } satisfies PasteGuard;
  const write = queuedInputSubmitter(input.automated, guarded);
  const command = queuedInputSubmitter(input.automated, commandGuard);
  const submit: ControlSubmitter = (...args) => (args[1] === "command" ? command : write)(...args);
  const rawDraft = bindRawDraftClearance(
    input.caller,
    () => {
      const composer = options.composer();
      return Boolean(composer.emptyFrame() ?? composer.workingEmptyFrame?.());
    },
    submit,
  );
  const native = bindNativeInput(session, events, options.readEmpty, rawDraft);
  const cleanup = input.composerCleanup(
    options.blocked,
    closing,
    native.readEmpty,
    prompts?.cleared,
    target.blocked,
    (keys) => options.composer().captureModalEscape?.(keys),
  );
  const controlQueue = new ControlQueue(
    native.submit,
    () => notRunningError(options.agent),
    (origin) => {
      // Caller-start evidence can move an idle session to running before its Enter.
      startedDuringTurn = session.status === "running";
      options.turnStarted(origin);
    },
    () => session.status === "running",
    session.stopCompletion.submitted,
    cleanup,
    native.admit,
  );
  controlQueue.watchInputTarget = target.watch;
  controlQueue.waitForInputTarget = target.wait;
  controlQueue.waitForComposerClearance = rawDraft.wait;
  registerTurnLoopHold(session, () => controlQueue.holdLoops());
  return { controlQueue, pasteGuard: guarded, promptSubmissions: prompts };
}

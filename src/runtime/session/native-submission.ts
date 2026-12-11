/** Bind physical submissions and native idle evidence to a live session (PRD §5.8/§5.9). */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import { ControlQueue } from "../../core/control-queue/index.ts";
import type { AdmitOperation, ControlSubmitter } from "../../core/control-queue/types.ts";
import { ownsStagedAttachment } from "../../core/input/composer-owner.ts";
import { queuedInputSubmitter, type RecoveryComposer } from "../../core/input/index.ts";
import type {
  BeforePasteEnter,
  PasteConfirmation,
  PasteDraftLease,
} from "../../core/input/paste-guard.ts";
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
import { capturePasteDraftLease } from "./paste-draft-lease.ts";
import { PasteSubmissionTracker } from "./paste-submission-tracker.ts";
import type { PromptNormalizer } from "./prompt-submissions/draft.ts";
import { PromptSubmissions } from "./prompt-submissions/index.ts";
import type { SessionInputOwnership } from "./session-input.ts";
import type { SessionStatusEmitter } from "./status-wiring.ts";

export function bindNativeInput(
  session: SessionLifecycle,
  events: SessionStatusEmitter,
  readEmpty: () => object | undefined,
  submit: ControlSubmitter,
) {
  let loopEnter: BeforePasteEnter | undefined;
  const observed = {
    get status() {
      return session.status;
    },
    on: events.on.bind(events),
  };
  registerNativeIdle(session, nativeIdleSource(session, readEmpty));
  const admit: AdmitOperation = (origin, signal) => {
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
  const write: ControlSubmitter = (
    input,
    mode,
    signal,
    submitted,
    beforeEnter,
    messageWriteGuard,
  ) =>
    submit(
      input,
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
  let latestDraft: PasteDraftLease | undefined;
  const pasteGuard = watchSessionPastes(
    {
      ...(prompts?.guard(guard) ?? guard),
      onRecoveryFailure,
      captureDraft: (payload) => {
        const hasOwnedStagedImages = ownsStagedAttachment(input.automated);
        const draft = options.composer().captureDraft?.(payload, hasOwnedStagedImages);
        if (!draft) return undefined;
        latestDraft?.supersede();
        latestDraft = capturePasteDraftLease(input.caller, draft, options.blocked, closing);
        return latestDraft;
      },
      forwardPasteEnter: (forward, enter) =>
        session.submissionLedger.forwardEnter(forward, {
          newIdentity:
            enter.phase === "first" &&
            !(enter.guidance && startedDuringTurn && session.status === "running"),
          verify: () => enter.verify?.(enter.phase),
        }),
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
  const guarded = { ...pasteGuard, blocked: target.blocked };
  const write = queuedInputSubmitter(input.automated, guarded);
  const command = queuedInputSubmitter(input.automated, pasteGuard);
  const submit: ControlSubmitter = (...args) => (args[1] === "command" ? command : write)(...args);
  const native = bindNativeInput(session, events, options.readEmpty, submit);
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
  registerTurnLoopHold(session, () => controlQueue.holdLoops());
  return { controlQueue, pasteGuard: guarded, promptSubmissions: prompts };
}

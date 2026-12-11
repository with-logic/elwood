/** Bind physical submissions and native idle evidence to a live session (PRD §5.8/§5.9). */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import { ControlQueue } from "../../core/control-queue/index.ts";
import type { AdmitOperation, ControlSubmitter } from "../../core/control-queue/types.ts";
import { queuedInputSubmitter, type RecoveryComposer } from "../../core/input/index.ts";
import type { BeforePasteEnter, PasteConfirmation } from "../../core/input/paste-guard.ts";
import { reserveLoopSubmission } from "../../core/simple/loop-boundary.ts";
import { registerTurnLoopHold } from "../../core/simple/loop-hold.ts";
import { type IdleSource, registerNativeIdle } from "../../core/simple/native-idle.ts";
import { observeOwnedLoop } from "../../core/simple/owned-loop.ts";
import { nativeTurnReader } from "../../core/simple/submission-context.ts";
import type { ElwoodWarningEvent } from "../../core/types.ts";
import { pasteRecoveryFailedWarning } from "../../core/warnings/paste-recovery.ts";
import { screenUnrecognizedWarning } from "../../core/warnings/screen.ts";
import { captureRenderProgress, subscribeRender } from "../../terminal/cursor.ts";
import type { SessionLifecycle } from "./lifecycle.ts";
import { bindLiveInputTarget } from "./live-input-target.ts";
import { notRunningError } from "./not-running.ts";
import { watchSessionPastes } from "./paste-confirmation.ts";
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
  const pasteGuard = watchSessionPastes(
    { ...(prompts?.guard(guard) ?? guard), onRecoveryFailure },
    () => session.inputConfirmation,
  );
  const target = bindLiveInputTarget({
    terminal: input.caller,
    closing,
    composer: options.composer,
    isInputBlocked: options.blocked,
    hasLeftStarting: () => session.status !== "starting",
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
  );
  const controlQueue = new ControlQueue(
    native.submit,
    () => notRunningError(options.agent),
    options.turnStarted,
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
type IdleSession = Pick<
  SessionLifecycle,
  "terminal" | "closing" | "status" | "inputBlocking" | "automationInputBlocking"
>;

/**
 * A session's native idle evidence, read once its frame is classified: a render notifies its
 * listeners before the PTY render observer classifies the frame (C-API-48). Only the CLI's
 * output after Enter is progress: a host render wakes the read but never supplies it. Unsubscribing
 * also cancels a delivery already queued.
 * The resize repaint window uses the same delivery path (C-PTY-09).
 */
export function nativeIdleSource(
  session: IdleSession,
  readEmpty: () => object | undefined,
): IdleSource {
  return {
    capture: () => {
      const progressed = captureRenderProgress(session.terminal, "pty");
      const isReady = () =>
        !session.closing.signal.aborted &&
        progressed() &&
        session.status === "ready" &&
        !session.inputBlocking &&
        !session.automationInputBlocking;
      return { isReady, isIdle: () => isReady() && readEmpty() !== undefined };
    },
    subscribe: (listener) => {
      let live = true;
      const off = subscribeRender(session.terminal, () =>
        queueMicrotask(() => {
          if (live) listener();
        }),
      );
      return () => {
        live = false;
        off();
      };
    },
  };
}

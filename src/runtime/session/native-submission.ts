/** Bind physical submissions and native idle evidence to a live session (PRD §5.8/§5.9). */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import { ControlQueue } from "../../core/control-queue/index.ts";
import type { AdmitOperation, ControlSubmitter } from "../../core/control-queue/types.ts";
import { queuedInputSubmitter, type RecoveryComposer } from "../../core/input/index.ts";
import type { BeforePasteEnter } from "../../core/input/paste-guard.ts";
import { reserveLoopSubmission } from "../../core/simple/loop-boundary.ts";
import { registerTurnLoopHold } from "../../core/simple/loop-hold.ts";
import { type IdleSource, registerNativeIdle } from "../../core/simple/native-idle.ts";
import { observeOwnedLoop } from "../../core/simple/owned-loop.ts";
import { nativeTurnReader } from "../../core/simple/submission-context.ts";
import type { ElwoodWarningEvent } from "../../core/types.ts";
import { captureRenderProgress, subscribeRender } from "../../terminal/cursor.ts";
import { watchSessionPastes } from "./backstop-input.ts";
import type { SessionLifecycle } from "./lifecycle.ts";
import { notRunningError } from "./not-running.ts";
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
  session: SessionLifecycle,
  input: SessionInputOwnership,
  events: SessionStatusEmitter,
  options: {
    readonly agent: ElwoodAgentKind;
    readonly releaseOwnsFrame: () => boolean;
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
  const pasteGuard = watchSessionPastes(prompts?.guard(guard) ?? guard, session, events, {
    ...options,
    submissionOrder: submissions,
  });
  const submit = queuedInputSubmitter(input.automated, pasteGuard);
  const native = bindNativeInput(session, events, options.readEmpty, submit);
  const idle = nativeIdleSource(session, native.readEmpty);
  registerNativeIdle(session, idle);
  const controlQueue = new ControlQueue(
    native.submit,
    () => notRunningError(options.agent),
    options.turnStarted,
    () => session.status === "running",
    session.stopCompletion.submitted,
    input.composerCleanup(options.blocked, closing, native.readEmpty, prompts?.cleared, () => {
      // A clear acknowledgment may still arrive after the raw write starts.
      // Require new readiness as well as a fresh native empty composer.
      controlQueue.suspendReadiness();
      const release = controlQueue.holdReadyInput();
      const { isIdle } = idle.capture();
      let readyAfterTakeover = false;
      const check = () => {
        if (!(readyAfterTakeover && isIdle())) return;
        stop();
        release();
      };
      const offRender = idle.subscribe(check);
      const offActivity = events.on("activity", (activity) => {
        if (activity.kind !== "status" || activity.label !== "ready") return;
        readyAfterTakeover = true;
        check();
      });
      const stop = () => {
        offRender();
        offActivity();
        closing.removeEventListener("abort", stop);
      };
      closing.addEventListener("abort", stop, { once: true });
    }),
    native.admit,
  );
  registerTurnLoopHold(session, () => controlQueue.holdLoops());
  return { controlQueue, pasteGuard, promptSubmissions: prompts };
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

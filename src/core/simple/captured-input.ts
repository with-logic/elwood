/** Snapshot facade turn options before queueing (PRD §5.8, C-API-44/50). */
import type { ElwoodAgentSession } from "../agent-session.ts";
import { elwoodError, toError } from "../errors.ts";
import type { ImageCaptures } from "../images/capture.ts";
import type { CodexSendPromptOptions, SendPromptOptions } from "../images/types.ts";
import {
  effectivePromptTarget,
  validatePromptTargetOptions,
} from "../input/prompt-input-target.ts";
import { readSendId } from "../input/send-id.ts";
import { checkedSendSignal, waitForSendLaunch } from "../input/submission-cancel.ts";
import { submissionTimeout } from "../input/submission-writes.ts";
import { personaBoundary } from "../persona.ts";
import { type ElwoodSessionStatus, terminalStatuses } from "../status-categories.ts";
import { assertStopInput } from "../stop-input.ts";
import type { TurnEvent } from "./events.ts";
import { loopBoundaryTail } from "./loop-boundary.ts";
import { holdTurnLoops } from "./loop-hold.ts";
import { runTurn } from "./turn.ts";
import type { NativeTurnReader } from "./turn-identity.ts";
import type { TurnQueue } from "./turn-queue.ts";
import type { BoundarySignalReader, TurnOptions } from "./turn-types.ts";

type Facade = {
  readonly status: ElwoodSessionStatus;
  readonly session?: (ElwoodAgentSession & { readonly everReady?: boolean }) | undefined;
  start(): Promise<ElwoodAgentSession>;
};

function assertInputAvailable(facade: Facade): void {
  if (facade.session) assertStopInput(facade.session);
  if (terminalStatuses.has(facade.status))
    throw elwoodError("session_not_running", "Session is not running.");
}

export function capturedTurn(
  captures: ImageCaptures,
  queue: TurnQueue,
  facade: Facade,
  readBoundarySignal: BoundarySignalReader,
  prompt: string,
  options?: TurnOptions,
  readNativeTurn?: NativeTurnReader,
): AsyncGenerator<TurnEvent> {
  let captured: { readonly options: TurnOptions | undefined; readonly release: () => void };
  try {
    assertInputAvailable(facade);
    captured = captures.capture(options);
  } catch (error) {
    return failedTurn(error);
  }
  // Start and reserve the slot at the call, so close joins this same launch.
  let starting: Promise<ElwoodAgentSession>;
  const live = facade.session;
  // A ready listener can reserve a turn before the same transition drains due loops.
  // Install its hold synchronously when startup has already supplied a live session.
  let releaseLoopHold: () => void = live ? holdTurnLoops(live) : () => undefined;
  const release = () => {
    captured.release();
    releaseLoopHold();
  };
  try {
    starting = facade.start().then((session) => {
      if (!live) releaseLoopHold = holdTurnLoops(session);
      return session;
    });
    // Startup may reject while this reserved turn still awaits its predecessor.
    void starting.catch(() => undefined);
  } catch (error) {
    release();
    return failedTurn(error);
  }
  return queue.enqueue(async () => {
    try {
      const session = await starting;
      await personaBoundary(session);
      await loopBoundaryTail(session);
      const turn = runTurn(session, prompt, {
        ...captured.options,
        readBoundarySignal,
        readNativeTurn,
      });
      void turn.boundary.then(release);
      return turn;
    } catch (error) {
      release();
      throw error;
    }
  });
}

async function* failedTurn(error: unknown): AsyncGenerator<TurnEvent> {
  yield await Promise.reject(error);
}

/** Raw facade controls capture before the lazy-start await as ergonomic turns do. */
export async function capturedSend(
  captures: ImageCaptures,
  facade: Facade,
  method: "sendPrompt" | "sendMessage" | "sendGuidance",
  input: string,
  options?: CodexSendPromptOptions,
): Promise<void> {
  try {
    assertInputAvailable(facade);
  } catch (error) {
    throw submissionTimeout(toError(error), "none");
  }
  const signal = checkedSendSignal(options?.signal);
  const sendId = readSendId(options);
  const images = options?.images;
  const inputTargetTimeout = options?.inputTargetTimeout;
  const onRetainedDraftBlocked =
    method === "sendPrompt" ? options?.onRetainedDraftBlocked : undefined;
  const requestedTarget = method === "sendPrompt" ? options?.inputTarget : undefined;
  const startupWaitMs = method === "sendPrompt" ? options?.startupWaitMs : undefined;
  const invalid = validatePromptTargetOptions(requestedTarget, startupWaitMs);
  if (invalid) throw invalid;
  // Snapshot readiness at the facade call unless the host explicitly bounds the startup wait.
  const inputTarget = effectivePromptTarget(requestedTarget, facade.session?.everReady === true);
  let targetOptions: SendPromptOptions = {};
  if (startupWaitMs !== undefined) targetOptions = { inputTarget: "unchecked", startupWaitMs };
  else if (inputTarget !== "verified") targetOptions = { inputTarget };
  const snapshot = options && {
    ...(sendId === undefined ? {} : { sendId }),
    ...(images === undefined ? {} : { images }),
    ...(inputTargetTimeout === undefined ? {} : { inputTargetTimeout }),
    ...(onRetainedDraftBlocked === undefined ? {} : { onRetainedDraftBlocked }),
    ...targetOptions,
    ...(signal === undefined ? {} : { signal }),
  };
  const captured = captures.capture(snapshot);
  try {
    const session = await waitForSendLaunch(facade.start(), signal);
    return await session[method](input, captured.options);
  } finally {
    captured.release();
  }
}

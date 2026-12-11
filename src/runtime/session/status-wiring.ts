/**
 * Connects lifecycle status transitions to the control queue, loops, event
 * delivery, and cleanup (PRD §5.3/§5.9, C-API-42). Status and activity events are
 * emitted here, and a status listener's exception does not skip the status activity.
 * Outside the Claude hook observation boundary, that exception then propagates to the
 * caller. For `initial_ready`, the caller releases the queue and warns instead. Inside
 * that boundary, hook-scoped capture completes the transition and reports C-HOOK-22.
 * The engine commits its live `current` status BEFORE emitting, so a throw here can
 * never leave the emitted event disagreeing with that live status (§8.2).
 */

import {
  activityFromStatus,
  type ElwoodActivityEvent,
  type ElwoodAgentKind,
} from "../../core/activity/index.ts";
import type { CompactEmitter } from "../../core/compact.ts";
import { runEach } from "../../core/contained.ts";
import type { ControlQueue } from "../../core/control-queue/index.ts";
import type { ElwoodDeliveryEvent } from "../../core/delivery/types.ts";
import type { QuestionObservationEmitter } from "../../core/questions/observers.ts";
import type { TurnBoundaryHook } from "../../core/simple/turn-types.ts";
import { outsideStopInput } from "../../core/stop-input.ts";
import type { ElwoodSessionStatus, Unsubscribe } from "../../core/types.ts";
import { SessionStatusEngine } from "../status-evidence.ts";
import type { LoopEventEmitter, SessionLoops } from "./loops.ts";

type StatusEvent = { readonly elwoodSessionId: string; readonly status: ElwoodSessionStatus };

/** The emitter surface a session's status, compact, loop, and activity wiring needs. */
export type SessionStatusEmitter = CompactEmitter &
  LoopEventEmitter &
  QuestionObservationEmitter & {
    emit(event: "status", payload: StatusEvent): void;
    emit(event: "activity", payload: ElwoodActivityEvent): void;
    emit(event: "delivery", payload: ElwoodDeliveryEvent, containRejections: true): void;
    on(event: "activity", handler: (event: ElwoodActivityEvent) => void): Unsubscribe;
    on(event: "hook", handler: (event: TurnBoundaryHook) => void): Unsubscribe;
    on(event: "terminal:exit", handler: () => void): Unsubscribe;
  };

type StatusWiringInput = {
  readonly agent: ElwoodAgentKind;
  readonly elwoodSessionId: string;
  readonly emitter: SessionStatusEmitter;
  readonly queue: ControlQueue;
  readonly loops: SessionLoops;
  readonly markReady: () => void;
  readonly cleanup: () => void;
};

export function createSessionStatusEngine(input: StatusWiringInput): SessionStatusEngine {
  // Both a turn in progress and a blocking dialog suspend delivery the same way:
  // the queue stops draining and due loops wait (§5.9: "a due loop waits while the
  // session is running, blocked, or otherwise unable to accept a message"). Neither
  // implies a NEW turn — that is `turnStarted`, driven by the queue's own submission.
  const suspend = () => {
    input.loops.running();
    input.queue.suspendReadiness();
  };
  return new SessionStatusEngine({
    onReady: input.markReady,
    emitStatus: (status) =>
      emitStatusEvents(input.emitter, input.agent, input.elwoodSessionId, status),
    queueRunning: suspend,
    // Released internal work outlives Stop, as status observers do.
    queueReady: () =>
      outsideStopInput(() =>
        // Ready is already committed. Release the queue even if loop maintenance fails.
        runEach(
          () => input.loops.ready(),
          () => input.queue.markReady(),
        ),
      ),
    queueBlocked: suspend,
    queueClose: () => {
      input.loops.pause();
      input.queue.close();
    },
    cleanup: input.cleanup,
  });
}

/**
 * Deliver status and derived activity. A throwing status listener does not skip the
 * activity; the first failure propagates outside hook observation scopes (C-API-72).
 * Status changes are not hook-scoped, even when a Stop makes them: their listeners, and
 * the timers and Promise continuations those start, keep the authority to send to the
 * session after that Stop is finalized (C-HOOK-04).
 */
export function emitStatusEvents(
  emitter: SessionStatusEmitter,
  agent: ElwoodAgentKind,
  id: string,
  status: ElwoodSessionStatus,
): void {
  outsideStopInput(() =>
    runEach(
      () => emitter.emit("status", { elwoodSessionId: id, status }),
      () => emitter.emit("activity", activityFromStatus(agent, id, status)),
    ),
  );
}

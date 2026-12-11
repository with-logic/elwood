/** Native idle evidence for a submitted turn (PRD §5.8/§5.9). */
import type { IdleSource } from "../../core/simple/native-idle.ts";
import { captureRenderProgress, subscribeRender } from "../../terminal/cursor.ts";
import type { SessionLifecycle } from "./lifecycle.ts";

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

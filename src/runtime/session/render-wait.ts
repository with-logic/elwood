/**
 * Initial readiness waits for received PTY output to render and a resize to settle
 * (PRD §5.3, C-API-28 and C-PTY-09). If rendering fails the last frame stands in for
 * undrawn output, and writes stay withheld (C-API-56). It also tells whether the launch shell
 * has handed off to the CLI (C-PTY-10).
 */
import { runContained } from "../../core/contained.ts";
import { launchHandedOff } from "../../pty/launch-handoff.ts";
import { ptyOutputPending, repaintPending } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { onRenderFailed } from "../../terminal/render-failure.ts";

export type RenderWait = {
  /** The session's terminal, bound before its PTY output can arrive. */
  readonly bind: (terminal: ElwoodTerminal) => void;
  /** Output is undrawn or the resize repaint is pending. Both will notify the frame observer. */
  readonly awaitingFrame: () => boolean;
  /** Also includes an open synchronized update, which the agent might never end. */
  readonly rendering: () => boolean;
  /** The launch shell handed off to the CLI, which drew after it (C-PTY-10). */
  readonly handedOff: () => boolean;
};

/** `afterFailedRender` judges, on the last frame, what waited for a render that failed. */
export function createRenderWait(afterFailedRender: () => void): RenderWait {
  let terminal: ElwoodTerminal | undefined;
  const terminalIfRenderHealthy = () => (terminal?.renderFailed === false ? terminal : undefined);
  const awaitingFrame = () => {
    if (terminal !== undefined && repaintPending(terminal)) return true;
    const current = terminalIfRenderHealthy();
    return current !== undefined && ptyOutputPending(current);
  };
  return {
    bind: (bound) => {
      terminal = bound;
      onRenderFailed(bound.xterm, afterFailedRender);
    },
    awaitingFrame,
    rendering: () =>
      awaitingFrame() || terminalIfRenderHealthy()?.xterm.modes.synchronizedOutputMode === true,
    handedOff: () => terminal !== undefined && launchHandedOff(terminal.xterm),
  };
}

export type DeferredBackstop = {
  /** The backstop fell: judge now or on the frame after the render or resize settles. */
  readonly fall: () => void;
  /** Try the deferred backstop after a draw, resize wake or render failure. */
  readonly settle: () => void;
  readonly cancel: () => void;
};

/**
 * A backstop that falls during an open synchronized update alone judges at once.
 * As at the backstop itself, a throwing evidence check arms no release (C-API-76).
 */
export function createDeferredBackstop(render: RenderWait, judge: () => void): DeferredBackstop {
  let deferred = false;
  const settle = () => {
    if (!deferred || render.awaitingFrame()) return;
    deferred = false;
    runContained(judge);
  };
  return {
    fall: () => {
      deferred = true;
      settle();
    },
    settle,
    cancel: () => {
      deferred = false;
    },
  };
}

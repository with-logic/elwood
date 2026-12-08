/**
 * Initial readiness waits for received PTY output to render and a resize to settle
 * (PRD §5.3, C-API-28 and C-PTY-09). If rendering fails the last frame stands in for
 * undrawn output, and writes stay withheld (C-API-56). It also tells whether the launch shell
 * has handed off to the CLI (C-PTY-10).
 */
import { runContained } from "../../core/contained.ts";
import { ptyOutputPending, repaintPending, settledCursorVisible } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { paintedAfterLaunchHandoff } from "../../terminal/launch-handoff.ts";
import { onRenderFailed } from "../../terminal/render-failure.ts";
import { stagedEcho, withoutStagedEcho } from "../readiness/startup-denylist.ts";
import { stagedInputText } from "./session-input.ts";

export type RenderWait = {
  /** The session's terminal, bound before its PTY output can arrive. */
  readonly bind: (terminal: ElwoodTerminal) => void;
  /** Output is undrawn or the resize repaint is pending. Both will notify the frame observer. */
  readonly awaitingFrame: () => boolean;
  /** Also includes an open synchronized update, which the agent might never end. */
  readonly rendering: () => boolean;
  /** The launch shell handed off to the CLI, which drew after it (C-PTY-10). */
  readonly paintedAfterHandoff: () => boolean;
  /**
   * `text`, when it is the live frame, without Elwood's staged input the CLI echoes at its
   * visible input cursor (C-API-76); otherwise `text` as it is.
   */
  readonly withoutStagedEcho: (text: string) => string;
  /** Drop the staged input's normalized copy, kept only while frames are judged for its echo. */
  readonly forgetStagedEcho: () => void;
};

/** `afterFailedRender` judges, on the last frame, what waited for a render that failed. */
export function createRenderWait(afterFailedRender: () => void): RenderWait {
  let terminal: ElwoodTerminal | undefined;
  const terminalIfRenderHealthy = () => (terminal?.renderFailed === false ? terminal : undefined);
  let echo: { readonly staged: string; readonly echo: string } | undefined;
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
    paintedAfterHandoff: () => terminal !== undefined && paintedAfterLaunchHandoff(terminal.xterm),
    withoutStagedEcho: (text) => {
      const staged = terminal === undefined ? undefined : stagedInputText(terminal);
      // Up to 8 MiB of staged text, normalized once while it stays staged.
      if (!staged) echo = undefined;
      else if (echo?.staged !== staged) echo = { staged, echo: stagedEcho(staged) };
      if (terminal === undefined || echo === undefined || !settledCursorVisible(terminal.xterm))
        return text;
      const [before, after] = splitAtCursor(terminal.xterm, text);
      return withoutStagedEcho(before, after, echo.echo) ?? text;
    },
    forgetStagedEcho: () => {
      echo = undefined;
    },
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

/** `text`, the live frame's, before and after the terminal's cursor. */
function splitAtCursor(xterm: ElwoodTerminal["xterm"], text: string): [string, string] {
  const { cursorX, cursorY, baseY } = xterm.buffer.active;
  const rows = text.split("\n");
  const row = rows.slice(cursorY, cursorY + 1).join("");
  // The cursor counts cells, not characters: a wide character before it takes two.
  const at = xterm.buffer.active
    .getLine(baseY + cursorY)
    ?.translateToString(true, 0, cursorX).length;
  return [
    [...rows.slice(0, cursorY), row.slice(0, at)].join("\n"),
    [row.slice(at), ...rows.slice(cursorY + 1)].join("\n"),
  ];
}

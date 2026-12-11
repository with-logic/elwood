/** Initial input-loop evidence from a CLI's own output and startup hook (PRD §5.3, C-API-28). */
import { runContained } from "../../core/contained.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { paintedAfterLaunchHandoff } from "../../terminal/launch/handoff.ts";
import {
  inputLoopPasteEnabled,
  settledInputLoopSnapshot,
} from "../../terminal/launch/input-loop.ts";
import type { BackstopReleaseEvidence } from "./backstop-release.ts";
import { inputLoopSignalsEnabled } from "./input-loop-seam.ts";

const quietMs = 500;
type ScreenHolds = Pick<
  BackstopReleaseEvidence,
  "lateGate" | "preInputScreen" | "automatedPrompt" | "inputLoopHold"
>;

/** The quiet timer wakes the ordinary frame observer so automation and refusal rules read
 * the current screen. A fresh render cancels the previous interval, even for identical rows. */
export function createInputLoopWatch(rejudge: () => void, holds: ScreenHolds) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let quiet: ElwoodTerminal | undefined;
  let started = false;
  let stopped = false;
  let terminal: ElwoodTerminal | undefined;
  const signalled = (current: ElwoodTerminal) => started || inputLoopPasteEnabled(current.xterm);
  const observe = (current: ElwoodTerminal) => {
    if (stopped) return;
    terminal = current;
    clearTimeout(timer);
    quiet = undefined;
    if (!(inputLoopSignalsEnabled() && signalled(current))) return;
    timer = setTimeout(() => {
      quiet = current;
      runContained(rejudge);
    }, quietMs);
  };
  return {
    observe,
    sessionStarted() {
      if (started || stopped) return;
      started = true;
      if (terminal) observe(terminal);
    },
    accepts(frame: string, cols?: number) {
      return (
        quiet !== undefined &&
        signalled(quiet) &&
        paintedAfterLaunchHandoff(quiet.xterm) &&
        frame.trim() !== "" &&
        !holds.preInputScreen(frame, cols) &&
        !holds.lateGate?.screen(frame, cols) &&
        !holds.automatedPrompt?.(frame, cols) &&
        !holds.inputLoopHold?.(frame, cols) &&
        settledInputLoopSnapshot(quiet)?.text === frame
      );
    },
    stop() {
      stopped = true;
      quiet = undefined;
      terminal = undefined;
      clearTimeout(timer);
    },
  };
}

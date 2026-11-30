/** Replays captured native model picker navigation (C-API-23/24). */
import type { CapturedWalk } from "../helpers/captured-frames.ts";
import { type ScriptedTerminal, scripted } from "./scripted-terminal.ts";

export const down = "\u001b[B";
export const up = "\u001b[A";
export const escapeKey = "\u001b";

/** Paints each captured frame on its expected key. Escape and Claude's session key close it. */
export function replay(walk: CapturedWalk): ScriptedTerminal {
  const terminal = scripted(walk.opening);
  let next = 0;
  terminal.onInput = (input) => {
    const step = walk.steps[next];
    if (input === step?.key) {
      terminal.text = step.frame;
      next += 1;
    } else if (input === escapeKey || input === "s") terminal.text = "❯ ";
  };
  return terminal;
}

export const io = (terminal: ScriptedTerminal, signal?: AbortSignal) => ({
  terminal,
  submit: () => Promise.resolve(),
  ...(signal === undefined ? {} : { signal }),
});

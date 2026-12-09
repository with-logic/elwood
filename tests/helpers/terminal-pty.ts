/**
 * Supply PTY bytes to the real terminal renderer in tests (PRD §13 test seams), including from
 * a PTY whose session launch shell has handed off to the CLI (C-PTY-10).
 */
import { createLaunchHandoff, registerLaunchHandoff } from "../../src/pty/launch-handoff.ts";
import type { PtyProcess } from "../../src/pty/types.ts";
import { attachPtyTerminal, type ElwoodTerminal } from "../../src/terminal/headless.ts";
import type { PtyRenderObserver } from "../../src/terminal/render-cursor.ts";

export function setupTerminalPty(
  onRendered: PtyRenderObserver = () => {},
  write: PtyProcess["write"] = () => {},
  beforeAttach?: (pty: PtyProcess) => void,
) {
  let emit = (_data: string) => {};
  const pty: PtyProcess = {
    pid: 1,
    onData: (handler) => {
      emit = handler;
      return () => {};
    },
    onExit: () => () => {},
    write,
    resize: () => "resized",
    kill: () => {},
  };
  beforeAttach?.(pty);
  const terminal = attachPtyTerminal({ cols: 40, rows: 5 }, pty, onRendered);
  return { terminal, emit: (data: string) => emit(data) };
}

/** A terminal whose launch shell handed off to the CLI, which drew `cli` after it. */
export async function handedOffTerminal(): Promise<ElwoodTerminal> {
  const handoff = createLaunchHandoff();
  const { terminal, emit } = setupTerminalPty(undefined, undefined, (pty) =>
    registerLaunchHandoff(pty, handoff),
  );
  emit(`${handoff.marker}cli`);
  await terminal.settled();
  return terminal;
}

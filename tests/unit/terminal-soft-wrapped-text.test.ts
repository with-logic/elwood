/** VT soft wraps preserve word and space boundaries in credential labels (C-ATTN-06). */
import { expect, test } from "vitest";
import { softWrappedLiveText } from "../../src/terminal/snapshot.ts";
import { setupTerminalPty } from "../helpers/terminal-pty.ts";

test.each([
  { location: "inside a word", pad: 37, input: "Paste code", expected: "Paste code" },
  { location: "after a space", pad: 34, input: "Paste code", expected: "Paste code" },
  { location: "at a hard break", pad: 37, input: "Pas\r\nte code", expected: "Pas\nte code" },
])("C-ATTN-06 reconstructs xterm text $location", async ({ pad, input, expected }) => {
  const { terminal, emit } = setupTerminalPty();
  try {
    const prefix = " ".repeat(pad);
    emit(prefix + input);
    await terminal.settled();
    expect(softWrappedLiveText(terminal.xterm)).toBe(`${prefix}${expected}\n\n\n`);
  } finally {
    terminal.dispose();
  }
});

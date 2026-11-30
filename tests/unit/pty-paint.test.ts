/** Only printable PTY data provides resize repaint evidence (PRD §5.3, C-PTY-09). */
import { expect, test } from "vitest";
import { PtyPaint } from "../../src/terminal/pty-paint.ts";

test.each([
  ["plain text", ["a", "❯"], [true, true]],
  ["isolated zero-width formatting", ["\u200B\u200D\uFE0F", "❯\uFE0F"], [false, true]],
  ["whitespace and protocol replies", ["\r\n\x07\x7f", "\x1b[0n"], [false, false]],
  ["a split mouse mode sequence", ["\x1b", "[?10", "00h", "drawn"], [false, false, false, true]],
  ["C1 CSI followed by a character", ["\x9b", "38;2m●"], [false, true]],
  ["an interrupted sequence", ["\x1b[1\x1b[", "2J\x9b\x18", "text"], [false, false, true]],
  ["single ESC with intermediates", ["\x1b(", "B", "\x1b7\x1b[J"], [false, false, false]],
  ["a bell inside ESC", ["\x1b", "\x07(B", "text"], [false, false, true]],
  ["OSC title terminated by BEL", ["\x1b]0;trust", " title\x07"], [false, false]],
  ["split OSC terminator", ["\x9d2;trust\x1b", "\\visible"], [false, true]],
  [
    "escaped control string",
    ["\x1bPcontent", "\x1b;payload", "\x1b\\", "shown"],
    [false, false, false, true],
  ],
  ["C1 control string", ["\x90content\x07", "\x9ctext"], [false, true]],
  ["a canceled OSC", ["\x1b]payload\x1aA"], [true]],
  ["DCS alternates", ["\x98hidden\x9c\x1b_hidden\x1b\\", "text"], [false, true]],
] as const)("C-PTY-09 %s", (_name, chunks, proofs) => {
  const paint = new PtyPaint();
  expect(chunks.map((chunk) => paint.observe(chunk))).toEqual(proofs);
});

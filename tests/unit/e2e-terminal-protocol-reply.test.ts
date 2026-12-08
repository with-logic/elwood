/**
 * The real-CLI e2e input guards forward only terminal protocol replies, including Codex
 * 0.174's ANSI mode report, and never count Elwood's own input as one (PRD §12, C-E2E-31).
 * The e2e runs see only the replies their CLI asks for, so both sides are pinned here.
 */

import { expect, test } from "vitest";
import { isTerminalProtocolReply } from "../e2e/terminal-protocol-reply.ts";

test.each([
  ["an ANSI mode report", "\u001b[8;0$y"],
  ["a DEC mode report", "\u001b[?2026;2$y"],
  ["a cursor position report", "\u001b[12;40R"],
  ["device attributes", "\u001b[?1;2c"],
  ["a status report", "\u001b[0n"],
])("C-E2E-31 %s is a terminal protocol reply", (_, input) => {
  expect(isTerminalProtocolReply(input)).toBe(true);
});

test.each([
  ["Enter", "\r"],
  ["a bare Escape", "\u001b"],
  ["an arrow key", "\u001b[A"],
  ["a bracketed paste", "\u001b[200~hi\u001b[201~"],
  ["a mode report's text without its Escape", "[8;0$y"],
  ["typed digits", "3"],
])("C-E2E-31 %s is not a terminal protocol reply", (_, input) => {
  expect(isTerminalProtocolReply(input)).toBe(false);
});

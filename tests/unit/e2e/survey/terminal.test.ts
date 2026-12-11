/**
 * The signal survey's terminal parser (C-E2E-56, PRD §12): mode, keyboard-protocol and title
 * changes, kept once each, with a sequence split across chunks carried over; a title is recorded
 * raw and made content-free by `titleText`.
 */

import { describe, expect, test } from "vitest";
import { TerminalSignalParser, titleText } from "../../../e2e/survey/terminal-signals.ts";

const esc = "\u001b";
const redact = (text: string) => text.split("/scratch/p1").join("<project>");

describe("C-E2E-56 survey terminal signals", () => {
  test("records mode changes once, by name, and ignores modes it does not survey", () => {
    const parser = new TerminalSignalParser(redact);
    expect(parser.push(`${esc}[?2004h${esc}[?1004;25h`)).toEqual([
      { name: "bracketed-paste", detail: { on: true } },
      { name: "focus-reporting", detail: { on: true } },
    ]);
    expect(parser.push(`${esc}[?2004h`)).toEqual([]);
    expect(parser.push(`${esc}[?2004l`)).toEqual([
      { name: "bracketed-paste", detail: { on: false } },
    ]);
  });

  test("carries a sequence split across chunks", () => {
    const parser = new TerminalSignalParser(redact);
    expect(parser.push(`text${esc}[?20`)).toEqual([]);
    expect(parser.push("04h")).toEqual([{ name: "bracketed-paste", detail: { on: true } }]);
    expect(parser.push(`${esc}]0;half`)).toEqual([]);
    expect(parser.push(`title\u0007`)).toEqual([
      { name: "title", detail: { glyph: "none", title: "halftitle" } },
    ]);
    expect(parser.push(`${esc}(B${esc}`)).toEqual([]);
    expect(parser.push(`${"x".repeat(600)}`)).toEqual([]);
  });

  test("drops an unterminated sequence once it outgrows the carry bound", () => {
    const parser = new TerminalSignalParser(redact);
    expect(parser.push(`${esc}]0;${"x".repeat(600)}`)).toEqual([]);
    expect(parser.push("\u0007")).toEqual([]);
  });

  test("records kitty keyboard pushes, sets and pops as flag changes", () => {
    const parser = new TerminalSignalParser(redact);
    expect(parser.push(`${esc}[>1u`)).toEqual([
      { name: "kitty-keyboard", detail: { flags: 1, op: ">" } },
    ]);
    expect(parser.push(`${esc}[=1;1u`)).toEqual([]);
    expect(parser.push(`${esc}[=3u`)).toEqual([
      { name: "kitty-keyboard", detail: { flags: 3, op: "=" } },
    ]);
    expect(parser.push(`${esc}[<u`)).toEqual([
      { name: "kitty-keyboard", detail: { flags: 0, op: "<" } },
    ]);
    expect(parser.push(`${esc}[>u`)).toEqual([]);
  });

  test("classifies a title's leading glyph and records its text with paths redacted", () => {
    const parser = new TerminalSignalParser(redact);
    expect(parser.push(`${esc}]2;⠋ Fix the bug | /scratch/p1${esc}\\`)).toEqual([
      { name: "title", detail: { glyph: "braille-spinner", title: "Fix the bug | <project>" } },
    ]);
    expect(parser.push(`${esc}]2;⠙ Fix the bug | /scratch/p1\u0007`)).toEqual([]);
    expect(
      parser.push(`${esc}]0;✶ Task\u0007${esc}]0;✳ Claude Code\u0007${esc}]0;Task\u0007`),
    ).toEqual([
      { name: "title", detail: { glyph: "star-spinner", title: "Task" } },
      { name: "title", detail: { glyph: "star", title: "Claude Code" } },
      { name: "title", detail: { glyph: "none", title: "Task" } },
    ]);
  });

  test("keeps only a title's fixed parts once scrubbed", () => {
    expect(titleText("Fix the bug | <project>")).toBe("<text:11> | <project>");
    expect(titleText("Claude Code")).toBe("Claude Code");
    expect(titleText("[ ! ] Action Required | Fix | <project>")).toBe(
      "[ ! ] Action Required | <text:3> | <project>",
    );
  });
});

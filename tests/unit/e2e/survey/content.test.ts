/**
 * The signal survey's content check (C-E2E-56, PRD §12): a recording fails it when any string or
 * key it kept could carry prompt, reply or tool text, and the leak is named by place and length.
 */

import { describe, expect, test } from "vitest";
import { contentLeaks } from "../../../e2e/survey/content-free.ts";
import type { SurveyEntry } from "../../../e2e/survey/recorder.ts";

/** A hook entry with the given detail. */
function hook(detail: unknown): SurveyEntry {
  return { atMs: 0, source: "hook", name: "PostToolUse", detail };
}

describe("C-E2E-56 survey content check", () => {
  test("passes identifiers, placeholders, ordinals and fixed title parts", () => {
    const entries: SurveyEntry[] = [
      hook({ tool_name: "Bash", session_id: "id#1", tool_input: { command: "<text:2>" } }),
      hook({ tool_response: { answers: { "<key:0>": "<text:5>" }, type: "result" } }),
      { atMs: 0, source: "terminal", name: "title", detail: { text: "<glyph> | Claude Code" } },
      { atMs: 0, source: "step", name: "said", detail: { prompt: "Reply with OK" } },
    ];
    expect(contentLeaks(entries)).toEqual([]);
  });

  test("names free text, connector tools and title text by place and length", () => {
    const entries: SurveyEntry[] = [
      hook({ prompt: "hello there", tool_name: "mcp__x" }),
      { atMs: 0, source: "terminal", name: "title", detail: { text: "my project" } },
    ];
    expect(contentLeaks(entries)).toEqual([
      "hook:PostToolUse:prompt (11 chars)",
      "hook:PostToolUse:tool_name (6 chars)",
      "terminal:title:text (10 chars)",
    ]);
  });

  test("names a one-word value kept under a key that is not on the allowlist", () => {
    expect(contentLeaks([hook({ gitBranch: "main", status: "completed" })])).toEqual([
      "hook:PostToolUse:gitBranch (4 chars)",
    ]);
  });

  test("names an id kept verbatim and a word that describes the account", () => {
    const entries: SurveyEntry[] = [
      hook({ toolUseID: "toolu_01Abc", plan_type: "promax" }),
      hook({ wireToolInputs: { toolu_01Abc: { command: "ls" } }, ids: { "id#1": 1 } }),
    ];
    expect(contentLeaks(entries)).toEqual([
      "hook:PostToolUse:toolUseID (11 chars)",
      "hook:PostToolUse:plan_type (6 chars)",
      "hook:PostToolUse:<key of wireToolInputs> (11 chars)",
      "hook:PostToolUse:command (2 chars)",
    ]);
  });

  test("names any value in an account block that is not the account placeholder", () => {
    const entries: SurveyEntry[] = [
      hook({ rate_limits: { primary: { used_percent: "<account>" } }, plan_type: "<account>" }),
      hook({ rate_limits: { primary: { used_percent: 12 } }, credits: { has_credits: false } }),
      hook({ plan_type: "<text:3>", credits: null }),
    ];
    expect(contentLeaks(entries)).toEqual([
      "hook:PostToolUse:used_percent (2 chars)",
      "hook:PostToolUse:has_credits (5 chars)",
      "hook:PostToolUse:plan_type (8 chars)",
    ]);
  });

  test("names a one-word value inside a tool payload and a key that carries text", () => {
    const entries: SurveyEntry[] = [
      hook({ tool_input: { questions: [{ header: "Color" }] } }),
      hook({ tool_response: { answers: { Size: "<text:5>" } } }),
      hook({ "Which color?": 1 }),
    ];
    expect(contentLeaks(entries)).toEqual([
      "hook:PostToolUse:header (5 chars)",
      "hook:PostToolUse:<key of answers> (4 chars)",
      "hook:PostToolUse:<key of > (12 chars)",
    ]);
  });
});

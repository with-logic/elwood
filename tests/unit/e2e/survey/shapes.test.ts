/**
 * The signal survey's content-free shapes (C-E2E-56, PRD §12): fixtures keep structure and
 * identifiers but never free text, paths or account details, and ids become shared ordinals.
 */

import { describe, expect, test } from "vitest";
import { Ordinals, recordDetail, recordName, shapeOf } from "../../../e2e/survey/shapes.ts";

describe("C-E2E-56 survey shapes", () => {
  test("keeps identifiers, numbers and booleans and hides free text and paths", () => {
    const shape = shapeOf(
      {
        hook_event_name: "PreToolUse",
        tool_name: "AskUserQuestion",
        stop_hook_active: false,
        count: 2,
        prompt: "Reply with OK please",
        cwd: "/Users/someone/project",
        note: "a/b",
        email: "someone@example.com",
      },
      new Ordinals(),
    );
    expect(shape).toEqual({
      count: 2,
      cwd: "id#1",
      email: "<text:19>",
      hook_event_name: "PreToolUse",
      note: "<text:3>",
      prompt: "<text:20>",
      stop_hook_active: false,
      tool_name: "AskUserQuestion",
    });
  });

  test("hides one-word prompts and replies under their keys", () => {
    const shape = shapeOf(
      { prompt: "Hi", last_assistant_message: "OK", content: [{ text: "DONE", type: "text" }] },
      new Ordinals(),
    );
    expect(shape).toEqual({
      content: [{ text: "<text:4>", type: "text" }],
      last_assistant_message: "<text:2>",
      prompt: "<text:2>",
    });
  });

  test("hides every word of a tool's input and output, keeping ids and kinds", () => {
    const shape = shapeOf(
      {
        tool_name: "AskUserQuestion",
        tool_input: { questions: [{ header: "Color", options: ["Amber"] }] },
        tool_response: { answers: { "Which color?": "Amber", Size: "Large" }, type: "result" },
        input: { command: "ls", file_path: "/x" },
      },
      new Ordinals(),
    );
    expect(shape).toEqual({
      input: { command: "<text:2>", file_path: "id#1" },
      tool_input: { questions: [{ header: "<text:5>", options: ["<text:5>"] }] },
      tool_name: "AskUserQuestion",
      tool_response: { answers: { "<key:0>": "<text:5>", "<key:1>": "<text:5>" }, type: "result" },
    });
  });

  test("numbers ids by their shape and hides words that describe the account", () => {
    const shape = shapeOf(
      {
        detachedToolUseIds: ["toolu_01Abc"],
        requestRef: "a9b0cd74-434e-4c1e-b182-92a95724c020",
        revision: "retained_01a2616e-b951-7090-81fe-99e46e6ce644",
        rate_limits: { plan_type: "promax" },
        wireToolInputs: { toolu_01Abc: { command: "ls" } },
      },
      new Ordinals(),
    );
    expect(shape).toEqual({
      detachedToolUseIds: ["id#1"],
      rate_limits: { plan_type: "<account>" },
      requestRef: "id#2",
      revision: "id#3",
      wireToolInputs: { "id#1": { command: "<text:2>" } },
    });
  });

  test("keeps an account block's keys and hides every value in it, numbers, flags and nulls too", () => {
    const shape = shapeOf(
      {
        payload: {
          type: "token_count",
          rate_limits: { primary: { used_percent: 12.5, window_minutes: 300 }, secondary: null },
          credits: { has_credits: true, balance: "5" },
          plan_type: "pro",
          service_tier: "default",
          cyber_access_program: "eligible",
          userType: "external",
          inference_geo: "global",
          total_tokens: 40,
        },
      },
      new Ordinals(),
    );
    expect(shape).toEqual({
      payload: {
        credits: { balance: "<account>", has_credits: "<account>" },
        cyber_access_program: "<account>",
        inference_geo: "<account>",
        plan_type: "<account>",
        rate_limits: {
          primary: { used_percent: "<account>", window_minutes: "<account>" },
          secondary: "<account>",
        },
        service_tier: "<account>",
        total_tokens: 40,
        type: "token_count",
        userType: "<account>",
      },
    });
  });

  test("keeps a one-word value only under a structural key on the allowlist", () => {
    expect(
      shapeOf(
        { gitBranch: "main", command: "ls", status: "completed", model: "m1" },
        new Ordinals(),
      ),
    ).toEqual({ command: "<text:2>", gitBranch: "<text:4>", model: "m1", status: "completed" });
  });

  test("replaces a key that is not an identifier", () => {
    expect(shapeOf({ "a key": 1, plain: 2 }, new Ordinals())).toEqual({ "<key:0>": 1, plain: 2 });
  });

  test("numbers ids by value across records, so the same turn reads the same", () => {
    const ids = new Ordinals();
    expect(shapeOf({ turn_id: "abc", session_id: "xyz" }, ids)).toEqual({
      session_id: "id#1",
      turn_id: "id#2",
    });
    expect(shapeOf({ payload: { turn_id: "abc" } }, ids)).toEqual({ payload: { turn_id: "id#2" } });
    expect(
      shapeOf({ promptId: "p", toolUseId: "t", uuid: "u", transcriptPath: "/x" }, ids),
    ).toEqual({ promptId: "id#3", toolUseId: "id#4", transcriptPath: "id#5", uuid: "id#6" });
  });

  test("bounds depth and array length", () => {
    const deep = { a: { b: { c: { d: { e: { f: 1 } } } } }, list: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] };
    expect(shapeOf(deep, new Ordinals())).toEqual({
      a: { b: { c: { d: { e: "<object>" } } } },
      list: [1, 2, 3, 4, 5, 6, 7, 8, "<+2>"],
    });
    expect(shapeOf({ a: { b: { c: { d: { e: [1] } } } } }, new Ordinals())).toEqual({
      a: { b: { c: { d: { e: "<array:1>" } } } },
    });
    expect(shapeOf(null, new Ordinals())).toBeNull();
  });

  test("names records by type and subtype or payload type", () => {
    expect(recordName({ type: "event_msg", payload: { type: "task_complete" } })).toBe(
      "event_msg/task_complete",
    );
    expect(recordName({ type: "system", subtype: "turn_duration" })).toBe("system/turn_duration");
    expect(recordName({ type: "user", payload: "text" })).toBe("user");
    expect(recordName({ type: "user", payload: { kind: 1 } })).toBe("user");
    expect(recordName({ type: "attachment", attachment: { type: "date" } })).toBe(
      "attachment/date",
    );
    expect(recordName({ payload: null })).toBe("<untyped>");
    expect(recordName("line")).toBe("<not-a-record>");
    expect(recordName(null)).toBe("<not-a-record>");
  });

  test("keeps only the top-level keys of a record that carries session context", () => {
    const ids = new Ordinals();
    const attachment = { type: "attachment", attachment: { type: "tools", added: ["mcp__x"] } };
    expect(recordDetail("attachment/tools", attachment, ids)).toEqual({
      keys: ["attachment", "type"],
    });
    const worldState = { type: "world_state", payload: { tools: ["mcp__x"] } };
    expect(recordDetail("world_state", worldState, ids)).toEqual({ keys: ["payload", "type"] });
    expect(recordDetail("user", { type: "user", isMeta: true }, ids)).toEqual({
      isMeta: true,
      type: "user",
    });
  });
});

/** Bash approval correlation in normalized hook activity (PRD §5.4, C-API-12). */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { ClaudeHookEvent } from "../../src/claude/hooks/index.ts";
import { PermissionCall } from "../../src/core/activity/permission-call.ts";
import { type ElwoodAgentSession, startClaude, startCodex } from "../../src/index.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";

afterEach(() => {
  claude.resetFakes();
  codex.resetFakes();
});

test.each([
  ["claude", "claude-2.1.341/signals/permission.code-mode-off.jsonl"],
  ["claude", "claude-2.1.341/signals/permission.code-mode-on.jsonl"],
  ["codex", "codex-0.175.0/signals/approval.jsonl"],
] as const)("C-API-12 %s correlates captured Bash approval %s on the live session API", async (agent, fixture) => {
  const hooks: { source: string; name: string; detail: Record<string, unknown> }[] = readFileSync(
    new URL(`../fixtures/${fixture}`, import.meta.url),
    "utf8",
  )
    .trimEnd()
    .split("\n")
    .map((s) => JSON.parse(s));
  const helper = agent === "claude" ? claude : codex;
  helper.installFakes();
  const cwd = helper.tempDir();
  const path = join(cwd, "session.jsonl");
  writeFileSync(path, "");
  const session: ElwoodAgentSession = await (agent === "claude" ? startClaude : startCodex)({
    cwd,
  });
  try {
    const seen: unknown[] = [];
    session.on("activity", (event) => {
      if (event.kind === "hook" && event.hookEventName === "PermissionRequest")
        seen.push({ id: event.toolUseId, raw: event.raw });
    });
    let toolId: unknown;
    for (const { source, name, detail } of hooks) {
      if (source !== "hook") continue;
      const hook = { ...detail, cwd, transcript_path: path };
      expect((await helper.ptys[0]!.dispatchHook(session.elwoodSessionId, hook)).exitCode).toBe(0);
      if (name === "PreToolUse" && detail["tool_name"] === "Bash") toolId = detail["tool_use_id"];
      if (name === "PermissionRequest") {
        expect(toolId).toEqual(expect.any(String));
        expect(hook).not.toHaveProperty("tool_use_id");
        expect(seen).toEqual([{ id: toolId, raw: hook }]);
        return;
      }
    }
    throw new Error("Missing recorded PermissionRequest");
  } finally {
    await session.teardown();
  }
});

const base = { cwd: "/tmp", session_id: "session", transcript_path: "/native", prompt_id: "turn" };
const submit = { ...base, hook_event_name: "UserPromptSubmit", prompt: "run" } as const;
const pre = {
  ...base,
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_use_id: "a",
  tool_input: { command: "pwd" },
} as const;
const request = {
  ...base,
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: { command: "pwd" },
} as const;
function started() {
  const call = new PermissionCall("claude");
  call.observe(submit);
  call.observe(pre);
  return call;
}

test("only a matching main-session Bash request can inherit an ID", () => {
  const call = started();
  for (const delta of [
    { session_id: "other" },
    { prompt_id: "other" },
    { transcript_path: "/copy" },
    { agent_id: "child" },
    { tool_name: "AskUserQuestion" },
    { tool_use_id: "explicit" },
    { tool_input: { command: "ls" } },
    { tool_input: { command: "pwd", description: "new" } },
  ])
    expect(call.observe({ ...request, ...delta } as ClaudeHookEvent)).toBeUndefined();
  call.observe(submit);
  expect(call.observe(request)).toBe("a");
  call.observe({ ...base, hook_event_name: "Stop", stop_hook_active: false });
  expect(call.observe(request)).toBeUndefined();
});

test("completed, overlapping and unidentifiable calls cannot own a later approval", () => {
  const post = { ...pre, hook_event_name: "PostToolUse", tool_response: "" } as const;
  const call = started();
  call.observe({ ...post, tool_use_id: "other" });
  expect(call.observe(request)).toBe("a");
  call.observe(post);
  expect(call.observe(request)).toBeUndefined();
  call.observe(pre);
  call.observe({ ...pre, tool_use_id: "overlap" });
  call.observe(post);
  expect(call.observe(request)).toBeUndefined();
  call.observe({ ...submit, prompt_id: "next" });
  call.observe({ ...pre, prompt_id: "next", tool_use_id: undefined } as unknown as ClaudeHookEvent);
  call.observe({ ...pre, prompt_id: "next" });
  expect(call.observe({ ...request, prompt_id: "next" })).toBeUndefined();
});

test("partial native evidence leaves the request uncorrelated", () => {
  const call = started();
  expect(
    call.observe({ ...request, tool_input: {} } as unknown as ClaudeHookEvent),
  ).toBeUndefined();
  call.observe({ ...submit, prompt_id: null });
  expect(call.observe(request)).toBeUndefined();
});

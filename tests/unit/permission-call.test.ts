/** Bash approval correlation in normalized hook activity (PRD §5.4, C-API-12). */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { ClaudeHookEvent } from "../../src/claude/hooks/index.ts";
import { isClaudeHookInput } from "../../src/claude/validate/input.ts";
import { BashPermissionCalls } from "../../src/core/activity/permission-call.ts";
import { isRecord } from "../../src/core/predicates.ts";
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
  ["codex", "codex-0.180.0/signals/approval.jsonl"],
] as const)("C-API-12 %s correlates captured Bash approval %s on the live session API", async (agent, fixture) => {
  const hooks = readFileSync(new URL(`../fixtures/${fixture}`, import.meta.url), "utf8")
    .trimEnd()
    .split("\n")
    .flatMap((line) => {
      const row: unknown = JSON.parse(line);
      if (!isRecord(row) || row["source"] !== "hook") return [];
      const name = row["name"];
      const detail = row["detail"];
      if (typeof name !== "string" || !isRecord(detail)) throw new Error("Invalid captured hook");
      return [{ name, detail }];
    });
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
    for (const { name, detail } of hooks) {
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
const submit = {
  ...base,
  hook_event_name: "UserPromptSubmit",
  prompt: "run",
} as const satisfies ClaudeHookEvent;
const pre = {
  ...base,
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_use_id: "a",
  tool_input: { command: "pwd" },
} as const satisfies ClaudeHookEvent;
const request = {
  ...base,
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: { command: "pwd" },
} as const satisfies ClaudeHookEvent;
function started() {
  const call = new BashPermissionCalls("claude");
  call.observe(submit);
  call.observe(pre);
  return call;
}

const post = {
  ...pre,
  hook_event_name: "PostToolUse",
  tool_response: "",
} as const satisfies ClaudeHookEvent;

test.each([
  { ...request, session_id: "other" },
  { ...request, prompt_id: "other" },
  { ...request, transcript_path: "/copy" },
  { ...request, agent_id: "child" },
  { ...request, tool_name: "AskUserQuestion", tool_input: { questions: [] } },
  { ...request, tool_use_id: "explicit" },
  { ...request, tool_input: { command: "ls" } },
  { ...request, tool_input: { command: "pwd", description: "new" } },
] as const satisfies readonly ClaudeHookEvent[])("separate main-session Bash ownership from %j", (event) => {
  expect(started().observe(event)).toBeUndefined();
});

test.each([
  [
    "fields it adds",
    { command: "pwd", timeout: 1 },
    { command: "pwd", timeout: 1, reason: "why", scope: { net: true } },
    "a",
  ],
  ["a changed field", { command: "pwd", timeout: 1 }, { command: "pwd", timeout: 2 }, undefined],
  ["a dropped field", { command: "pwd", timeout: 1 }, { command: "pwd", reason: "why" }, undefined],
  ["nested call data", { command: "pwd", env: {} }, { command: "pwd", env: {} }, undefined],
] as const)("C-API-12 a Codex request with %s", (_name, called, asked, id) => {
  const turn = { cwd: "/tmp", session_id: "s", transcript_path: "/native", turn_id: "t" } as const;
  const codexTurn = { ...turn, model: "m", permission_mode: "default" } as const;
  const tool = { ...codexTurn, tool_name: "Bash" } as const;
  const calls = new BashPermissionCalls("codex");
  calls.observe({ ...codexTurn, hook_event_name: "UserPromptSubmit", prompt: "run" });
  calls.observe({ ...tool, hook_event_name: "PreToolUse", tool_use_id: "a", tool_input: called });
  expect(calls.observe({ ...tool, hook_event_name: "PermissionRequest", tool_input: asked })).toBe(
    id,
  );
});

test("the validated bridge rejects a missing command and leaves nested Bash input uncorrelated", () => {
  expect(isClaudeHookInput({ ...request, tool_input: {} })).toBe(false);
  const input = { command: "pwd", extension: { nested: true } };
  const call = new BashPermissionCalls("claude");
  const before = { ...pre, tool_input: input };
  const approval = { ...request, tool_input: input };
  expect(isClaudeHookInput(before)).toBe(true);
  expect(isClaudeHookInput(approval)).toBe(true);
  call.observe(submit);
  call.observe(before);
  expect(call.observe(approval)).toBeUndefined();
});

test.each([
  post,
  { ...pre, hook_event_name: "PostToolUseFailure", error: "declined" },
  { ...pre, hook_event_name: "PermissionDenied", reason: "denied" },
] as const satisfies readonly ClaudeHookEvent[])("$hook_event_name removes only its own Bash call", (ending) => {
  const calls = started();
  calls.observe({ ...ending, tool_use_id: "foreign" });
  expect(calls.observe(request)).toBe("a");
  calls.observe({ ...pre, tool_use_id: "b" });
  expect(calls.observe(request)).toBeUndefined();
  calls.observe(ending);
  expect(calls.observe(request)).toBe("b");
  calls.observe({ ...post, tool_use_id: "b" });
  expect(calls.observe(request)).toBeUndefined();
  calls.observe({ ...pre, tool_use_id: "c" });
  expect(calls.observe(request)).toBe("c");
});

test("same-turn guidance preserves a pending call and a new turn resets it", () => {
  const calls = started();
  calls.observe(submit);
  expect(calls.observe(request)).toBe("a");
  calls.observe({ ...submit, prompt_id: "next" });
  expect(calls.observe({ ...request, prompt_id: "next" })).toBeUndefined();
  calls.observe({ ...pre, prompt_id: "next" });
  calls.observe({ ...base, prompt_id: "next", hook_event_name: "Stop", stop_hook_active: false });
  expect(calls.observe({ ...request, prompt_id: "next" })).toBeUndefined();
  calls.observe({ ...submit, prompt_id: null });
  expect(calls.observe(request)).toBeUndefined();
});

test.each([
  "unknown",
  "duplicate",
  "overflow",
] as const)("%s ownership remains ambiguous for this turn", (reason) => {
  const calls = started();
  if (reason === "unknown") {
    const { tool_use_id: _id, ...unknown } = pre;
    calls.observe(unknown);
  } else if (reason === "duplicate") calls.observe(pre);
  else for (let i = 0; i < 32; i++) calls.observe({ ...pre, tool_use_id: String(i) });
  calls.observe(post);
  calls.observe({ ...pre, tool_use_id: "new" });
  expect(calls.observe(request)).toBeUndefined();
});

test("an unidentified completion cannot remove the pending Bash call", () => {
  const calls = started();
  const { tool_use_id: _id, ...unidentified } = post;
  calls.observe(unidentified);
  expect(calls.observe(request)).toBe("a");
});

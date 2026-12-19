/** A Codex subagent can share its parent's hook session ID while writing its own rollout (§5.7). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { type CodexHookEvent, type CodexHookEventFor, startCodex } from "../../src/index.ts";
import {
  becomeReady,
  finalAnswer,
  installFakes,
  ptys,
  resetFakes,
  rolloutHeader,
  tempDir,
} from "./helpers.ts";

afterEach(resetFakes);

function reply(text: string) {
  return `${JSON.stringify(finalAnswer(text))}\n`;
}

test("C-CODEX-23 same-session subagent hooks leave the parent rollout attached", async () => {
  installFakes();
  const cwd = tempDir();
  const parent = join(cwd, "parent.jsonl");
  const child = join(cwd, "child.jsonl");
  const agent = {
    cwd,
    session_id: "codex-1",
    turn_id: "turn-1",
    agent_id: "worker",
    agent_type: "explorer",
  };
  writeFileSync(parent, rolloutHeader(agent.session_id));
  writeFileSync(child, rolloutHeader(agent.agent_id));
  const session = await startCodex({ cwd });
  const { elwoodSessionId } = session;
  const pty = ptys[0]!;
  const replies: string[] = [];
  const states: string[] = [];
  const tools: CodexHookEvent[] = [];
  session.on("hook", (event) => {
    if (event.hook_event_name === "PreToolUse") tools.push(event);
  });
  session.on("activity", (event) => {
    if (event.kind === "assistant_message" && event.final) replies.push(event.text);
    if (event.subagent) states.push(event.subagent.state);
  });
  try {
    await becomeReady(elwoodSessionId, cwd, {
      session_id: agent.session_id,
      transcript_path: parent,
    });
    await pty.dispatchHook(elwoodSessionId, {
      ...agent,
      hook_event_name: "SubagentStart",
      transcript_path: child,
    } satisfies CodexHookEventFor<"SubagentStart">);
    appendFileSync(parent, reply("parent"));
    appendFileSync(child, reply("child"));
    await expect.poll(() => replies, { timeout: 3_000 }).toEqual(["parent"]);

    const tool = {
      ...agent,
      hook_event_name: "PreToolUse",
      transcript_path: child,
      tool_name: "Bash",
      tool_input: { command: "pwd" },
    } satisfies CodexHookEventFor<"PreToolUse">;
    await pty.dispatchHook(elwoodSessionId, tool);
    expect(tools).toEqual([tool]);
    appendFileSync(parent, reply("during tool use"));
    await expect.poll(() => replies, { timeout: 3_000 }).toEqual(["parent", "during tool use"]);

    await pty.dispatchHook(elwoodSessionId, {
      ...agent,
      hook_event_name: "SubagentStop",
      transcript_path: parent,
      agent_transcript_path: child,
      stop_hook_active: false,
    } satisfies CodexHookEventFor<"SubagentStop">);
    appendFileSync(parent, reply("after stop"));
    await expect
      .poll(() => replies, { timeout: 3_000 })
      .toEqual(["parent", "during tool use", "after stop"]);
  } finally {
    await session.teardown();
  }
  expect(states).toEqual(["started", "stopped"]);
  expect(replies).toEqual(["parent", "during tool use", "after stop"]);
});

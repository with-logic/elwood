/** Native Bash pre-tool input hold and permission lifecycle on the fake PTY (C-ATTN-01/02). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
import { isRecord } from "../../src/core/predicates.ts";
import { startClaude } from "../../src/index.ts";
import { installFakes, ptys, showComposer, tempDir } from "./helpers.ts";

type Row = Record<string, unknown>;
type Signal = { source: string; name: string; detail?: Row };

function readSignal(line: string, index: number): Signal {
  const row: unknown = JSON.parse(line);
  if (
    !isRecord(row) ||
    typeof row["source"] !== "string" ||
    typeof row["name"] !== "string" ||
    (row["detail"] !== undefined && !isRecord(row["detail"]))
  )
    throw new Error(`Invalid permission survey row ${index + 1}`);
  return {
    source: row["source"],
    name: row["name"],
    ...(row["detail"] && { detail: row["detail"] }),
  };
}

function toolResultMatches(detail: Row | undefined, toolUseId: string): boolean {
  const message = detail?.["message"];
  return (
    isRecord(message) &&
    Array.isArray(message["content"]) &&
    message["content"].some(
      (block: unknown) =>
        isRecord(block) && block["type"] === "tool_result" && block["tool_use_id"] === toolUseId,
    )
  );
}
export async function replay(
  mode: "off" | "on",
  decision?: () => Promise<{ behavior: "allow" | "deny" } | undefined>,
  replacement?: { tool_name: string; tool_input: Row },
) {
  const survey = readFileSync(
    new URL(
      `../fixtures/claude-2.1.341/signals/permission.code-mode-${mode}.jsonl`,
      import.meta.url,
    ),
    "utf8",
  )
    .trim()
    .split("\n")
    .map(readSignal);
  const permit = survey.findIndex((s) => s.source === "hook" && s.name === "PermissionRequest");
  const permission = survey[permit]?.detail;
  const opening = survey.slice(0, permit).filter((s) => s.source === "hook");
  const pre = opening.findLast(
    (s) => s.name === "PreToolUse" && s.detail?.["tool_name"] === "Bash",
  )?.detail;
  const toolUseId = pre?.["tool_use_id"];
  if (!(permission && pre && typeof toolUseId === "string"))
    throw new Error("Permission survey has no Bash pre-tool and permission hook pair");
  const result = survey
    .slice(permit + 1)
    .find(
      (s) => s.source === "log" && s.name === "user" && toolResultMatches(s.detail, toolUseId),
    )?.detail;
  if (!result) throw new Error("Permission survey has no matching Bash tool result");

  installFakes();
  const cwd = tempDir();
  const path = join(cwd, "session.jsonl");
  writeFileSync(path, "", { mode: 0o600 });
  const observe = vi.spyOn(ClaudeTranscriptWatcher.prototype, "observe");
  const session = await startClaude({
    cwd,
    ...(decision && { hooks: { PermissionRequest: decision } }),
  });
  const pty = ptys[0]!;
  const dispatch = (r: Row) =>
    pty.dispatchHook(session.elwoodSessionId, {
      ...r,
      ...(r["tool_name"] === "Bash" && replacement),
      cwd,
      transcript_path: path,
    });
  const labels: string[] = [];
  session.on("activity", (e) => {
    if (e.kind === "attention") labels.push(e.label);
  });
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  async function draw(data: string) {
    pty.emitData(data);
    await vi.advanceTimersByTimeAsync(10);
    await session.terminal.settled();
  }
  try {
    for (const { name, detail } of opening) {
      if (!detail) throw new Error(`Permission survey has no payload for ${name}`);
      if (name === "UserPromptSubmit") {
        const prompt = detail["prompt"];
        if (typeof prompt !== "string") throw new Error("Permission survey submit has no prompt");
        showComposer(pty);
        await vi.advanceTimersByTimeAsync(10);
        await session.terminal.settled();
        const first = session.sendPrompt(prompt);
        await vi.advanceTimersByTimeAsync(500);
        await first;
        await draw("\u001b[2J\u001b[Hesc to interrupt\r\n❯ ");
      }
      const reply = await dispatch(detail);
      if (reply.exitCode !== 0) throw new Error(`Captured ${name} hook failed: ${reply.stderr}`);
    }
    const observation = observe.mock.calls.findLastIndex(([seen]) => seen === path);
    const watcher = observe.mock.contexts[observation];
    observe.mockRestore();
    if (!(watcher instanceof ClaudeTranscriptWatcher)) throw new Error("No live transcript reader");
    const record = (changes: Row = {}) => {
      appendFileSync(
        path,
        `${JSON.stringify({ ...result, timestamp: new Date().toISOString(), ...changes })}\n`,
      );
      watcher.scan();
    };
    return {
      session,
      pty,
      draw,
      labels,
      pre,
      dispatch,
      record,
      request: () => dispatch(permission),
    };
  } catch (e) {
    observe.mockRestore();
    vi.useRealTimers();
    await session.teardown();
    throw e;
  }
}

/** Native Bash pre-tool input hold and permission lifecycle on the fake PTY (C-ATTN-01/02). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
import { startClaude } from "../../src/index.ts";
import { installFakes, ptys, showComposer, tempDir } from "./helpers.ts";

type Row = Record<string, unknown>;
type Signal = { source: string; name: string; detail: Row };
export async function replay(
  mode: "off" | "on",
  decision?: () => Promise<{ behavior: "allow" | "deny" } | undefined>,
  replacement?: { tool_name: string; tool_input: Row },
) {
  installFakes();
  const cwd = tempDir();
  const path = join(cwd, "session.jsonl");
  writeFileSync(path, "", { mode: 0o600 });
  const survey: Signal[] = readFileSync(
    new URL(
      `../fixtures/claude-2.1.341/signals/permission.code-mode-${mode}.jsonl`,
      import.meta.url,
    ),
    "utf8",
  )
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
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
  const permit = survey.findIndex((s) => s.name === "PermissionRequest");
  try {
    for (const { source, name, detail } of survey.slice(0, permit)) {
      if (source !== "hook") continue;
      if (name === "UserPromptSubmit") {
        showComposer(pty);
        await vi.advanceTimersByTimeAsync(10);
        await session.terminal.settled();
        const first = session.sendPrompt(String(detail["prompt"]));
        await vi.advanceTimersByTimeAsync(500);
        await first;
        await draw("\u001b[2J\u001b[Hesc to interrupt\r\n❯ ");
      }
      const reply = await dispatch(detail);
      if (reply.exitCode !== 0) throw new Error(`Captured ${name} hook failed: ${reply.stderr}`);
    }
    const pre = survey
      .slice(0, permit)
      .findLast((s) => s.name === "PreToolUse" && s.detail["tool_name"] === "Bash")!.detail;
    const result = survey
      .slice(permit + 1)
      .find(
        (s) =>
          s.source === "log" &&
          s.name === "user" &&
          JSON.stringify(s.detail).includes(`"tool_use_id":"${pre["tool_use_id"]}"`),
      )!.detail;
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
      request: () => dispatch(survey[permit]!.detail),
    };
  } catch (e) {
    observe.mockRestore();
    vi.useRealTimers();
    await session.teardown();
    throw e;
  }
}

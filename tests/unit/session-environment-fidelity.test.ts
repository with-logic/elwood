/** Replay the Elwood bridge beside caller-owned agent files (PRD §4.5 and C-E2E-06). */
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { isRecord } from "../../src/core/predicates.ts";
import { startClaude, startCodex } from "../../src/index.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";
import { restoreCodexHome, useCodexHome } from "../helpers/codex-home.ts";

afterEach(() => {
  claude.resetFakes();
  codex.resetFakes();
  restoreCodexHome();
});

function recordedHook(recording: string, name: string) {
  const fixture = readFileSync(new URL(`../fixtures/${recording}.jsonl`, import.meta.url), "utf8");
  const entry: unknown = fixture
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as unknown)
    .find((row) => isRecord(row) && row["source"] === "hook" && row["name"] === name);
  if (!(isRecord(entry) && isRecord(entry["detail"])))
    throw new Error(`Missing fixture hook ${name}`);
  return entry["detail"];
}

test("C-E2E-06 Claude keeps project settings and instructions while delivering bridge hooks", async () => {
  claude.installFakes();
  const cwd = claude.tempDir();
  mkdirSync(join(cwd, ".claude"));
  const settingsPath = join(cwd, ".claude", "settings.json");
  const settings = JSON.stringify({
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: "touch user-hook-fired" }] }] },
  });
  const instructionsPath = join(cwd, "CLAUDE.md");
  const instructions = "Reply briefly.\n";
  writeFileSync(settingsPath, settings);
  writeFileSync(instructionsPath, instructions);
  const starts = vi.fn();
  const loads = vi.fn();
  const hookErrors = vi.fn();
  const session = await startClaude({
    cwd,
    hooks: { SessionStart: starts, InstructionsLoaded: loads },
  });
  session.on("hookError", hookErrors);
  try {
    // Keep the native hook payload and bind its redacted paths to this fake session.
    const start = recordedHook("claude-2.1.341/signals/plain-turn.code-mode-off", "SessionStart");
    const paths = { cwd, transcript_path: join(cwd, "conversation.jsonl") };
    const pty = claude.ptys[0]!;
    await pty.dispatchHook(session.elwoodSessionId, { ...start, ...paths });
    const loaded = {
      ...paths,
      session_id: start["session_id"],
      hook_event_name: "InstructionsLoaded",
      file_path: realpathSync(instructionsPath),
      memory_type: "Project",
      load_reason: "session_start",
    };
    await pty.dispatchHook(session.elwoodSessionId, loaded);
    expect(starts).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ ...paths, source: "startup" }),
    );
    expect(loads).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(loaded));
    expect(hookErrors).not.toHaveBeenCalled();
    expect(readFileSync(settingsPath, "utf8")).toBe(settings);
    expect(readFileSync(instructionsPath, "utf8")).toBe(instructions);
  } finally {
    await session.teardown();
  }
});

test("C-E2E-06 Codex keeps its user hook configuration while delivering the bridge Stop", async () => {
  codex.installFakes();
  const cwd = codex.tempDir();
  const configPath = useCodexHome(codex.tempDir());
  const config =
    '[[hooks.SessionStart]]\nhooks = [{ type = "command", command = "touch user-hook-fired" }]\n';
  writeFileSync(configPath, config);
  const stops = vi.fn();
  const hookErrors = vi.fn();
  const session = await startCodex({ cwd, hooks: { Stop: stops } });
  session.on("hookError", hookErrors);
  try {
    const stop = recordedHook("codex-0.175.0/signals/plain-turn", "Stop");
    const payload = { ...stop, cwd, transcript_path: join(cwd, "rollout.jsonl") };
    await codex.ptys[0]!.dispatchHook(session.elwoodSessionId, payload);
    expect(stops).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(payload));
    expect(hookErrors).not.toHaveBeenCalled();
    expect(readFileSync(configPath, "utf8")).toBe(config);
  } finally {
    await session.teardown();
  }
});

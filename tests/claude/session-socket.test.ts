/**
 * Long state directories and persisted launch permissions across a real bridge restart.
 * Replays the start, completed turn and resumed SessionStart from Claude 2.1.341.
 * Covers PRD §8.1, C-STATE-12, C-STATE-13, C-CLAUDE-13 and C-API-29/32.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { isRecord } from "../../src/core/predicates.ts";
import { resumeClaude, startClaude } from "../../src/index.ts";
import { initialDeadlineMs } from "../../src/runtime/readiness/initial-ready.ts";
import { resetSocketHomeRootForTests } from "../../src/state/socket-home.ts";
import { readSessionRecord } from "../../src/state/store.ts";
import { isSurveyEntry } from "../e2e/survey/entry.ts";
import { launchArtifactPaths } from "../helpers/launch-artifacts.ts";
import {
  installFakes,
  ptys,
  readBridgeScript,
  resetFakes,
  showComposer,
  tempDir,
} from "./helpers.ts";

afterEach(resetFakes);

function resumeHooks(mode: "off" | "on") {
  const url = new URL(
    `../fixtures/claude-2.1.341/signals/resume.code-mode-${mode}.jsonl`,
    import.meta.url,
  );
  return readFileSync(url, "utf8")
    .trimEnd()
    .split("\n")
    .flatMap((line) => {
      const entry: unknown = JSON.parse(line);
      return isSurveyEntry(entry) &&
        entry.source === "hook" &&
        isRecord(entry.detail) &&
        ["SessionStart", "UserPromptSubmit", "Stop"].includes(entry.name)
        ? [entry.detail]
        : [];
    })
    .slice(0, 4);
}

test.each([
  {
    mode: "off",
    posture: { permissionMode: "bypassPermissions", tools: ["Read", "Glob", "Grep"] },
  },
  {
    mode: "on",
    posture: { permissionMode: "default", tools: ["Read", "Grep"], disallowedTools: ["Bash"] },
  },
] as const)("C-STATE-12 C-API-32 long stateDir reuses its socket home and $posture.permissionMode posture", async ({
  mode,
  posture,
}) => {
  const cwd = tempDir();
  const stateDir = join(cwd, "n".repeat(90), "deeply".repeat(16), "elwood-state");
  expect(stateDir.length).toBeGreaterThan(200);
  installFakes({ version: "2.1.341" });
  resetSocketHomeRootForTests();
  const transcript = join(cwd, "session.jsonl");
  writeFileSync(transcript, "");
  const hooks = resumeHooks(mode);
  expect(hooks.map((hook) => [hook["hook_event_name"], hook["source"]])).toEqual([
    ["SessionStart", "startup"],
    ["UserPromptSubmit", undefined],
    ["Stop", undefined],
    ["SessionStart", "resume"],
  ]);
  const received: string[] = [];
  const env = { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: mode === "on" ? "1" : "0" };
  const first = await startClaude({ cwd, stateDir, env, ...posture });
  let session = first;
  const id = first.elwoodSessionId;
  const sessionDir = join(stateDir, "sessions", id);
  const prompt = "Reply exactly: OK. Do not use tools.";
  async function replay(launch: number, hook: Record<string, unknown>) {
    const result = await ptys[launch]!.dispatchHook(
      id,
      {
        ...hook,
        cwd,
        transcript_path: transcript,
        ...("permission_mode" in hook && { permission_mode: posture.permissionMode }),
        ...(hook["hook_event_name"] === "UserPromptSubmit" && { prompt }),
      },
      stateDir,
    );
    expect(result.exitCode).toBe(0);
  }
  function checkLaunch(index: number) {
    const options = ptys[index]!.options;
    const args = options.args.join(" ");
    expect(args).toContain(`--permission-mode '${posture.permissionMode}'`);
    expect(args).toContain(`--tools '${posture.tools.join(",")}'`);
    if ("disallowedTools" in posture) expect(args).toContain("--disallowedTools 'Bash'");
    expect(readSessionRecord(stateDir, id).claude?.launch).toEqual(posture);
    return readBridgeScript(launchArtifactPaths(options, sessionDir).bridge).socketPath;
  }
  try {
    session.on("hook", (h) => received.push(h.hook_event_name));
    const socketPath = checkLaunch(0);
    const socketHome = dirname(socketPath);
    expect(socketPath.length).toBeLessThan(104);
    expect(dirname(socketHome)).toBe(tmpdir());
    const raw = JSON.parse(readFileSync(join(sessionDir, "session.json"), "utf8"));
    expect(raw).not.toHaveProperty("paths");
    await replay(0, hooks[0]!);
    vi.useFakeTimers();
    try {
      showComposer();
      await vi.advanceTimersByTimeAsync(initialDeadlineMs);
      expect(session.status).toBe("ready");
      const sent = session.sendMessage(prompt);
      void sent.catch(() => {});
      await vi.advanceTimersByTimeAsync(500);
      expect(ptys[0]!.writes.at(-1)).toBe("\r");
      await sent;
    } finally {
      vi.useRealTimers();
    }
    expect(ptys[0]!.writes).toContain(`\u001b[200~${prompt}\u001b[201~`);
    await replay(0, hooks[1]!);
    await replay(0, hooks[2]!);
    expect(received).toEqual(["SessionStart", "UserPromptSubmit", "Stop"]);
    await first.stop();
    expect(existsSync(socketHome)).toBe(false);
    session = await resumeClaude({ cwd, stateDir, env, elwoodSessionId: id });
    session.on("hook", (h) => received.push(h.hook_event_name));
    const resumedSocketPath = checkLaunch(1);
    expect(resumedSocketPath).not.toBe(socketPath);
    expect(dirname(resumedSocketPath)).toBe(socketHome);
    expect(resumedSocketPath.length).toBeLessThan(104);
    await replay(1, hooks[3]!);
    expect(received).toEqual(["SessionStart", "UserPromptSubmit", "Stop", "SessionStart"]);
    await session.teardown();
    expect(existsSync(socketHome)).toBe(false);
    expect(existsSync(sessionDir)).toBe(false);
  } finally {
    await session.teardown();
  }
});

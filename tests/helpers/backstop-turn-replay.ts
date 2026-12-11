/** Replay the native submit and ending hooks of the plain/rejected surveys (PRD §12, C-E2E-42/43/46). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "../../src/core/predicates.ts";
import type { ElwoodAgentKind, ElwoodAgentSession } from "../../src/index.ts";
import { isSurveyEntry } from "../e2e/survey/entry.ts";
import type { FakePty } from "./fake-pty.ts";

function replaySource(agent: ElwoodAgentKind, scenario: string, turn: number) {
  switch (agent) {
    case "claude":
      return {
        file: `claude-2.1.341/signals/${scenario}.code-mode-off`,
        hookId: { prompt_id: `prompt-${turn}` },
      };
    case "codex":
      return { file: `codex-0.175.0/signals/${scenario}`, hookId: { turn_id: `turn-${turn}` } };
    default:
      throw new Error(`No turn replay for ${agent satisfies never}`);
  }
}

/** Restore the local identities and prompt redacted by the survey. A rejected Codex turn has no ending hook. */
export async function replayTurnHooks(
  agent: ElwoodAgentKind,
  session: ElwoodAgentSession,
  pty: FakePty,
  prompt: string,
  turn: number,
  rejected = false,
) {
  const scenario = rejected ? "rejected-turn" : "plain-turn";
  const { file, hookId } = replaySource(agent, scenario, turn);
  const recording = readFileSync(new URL(`../fixtures/${file}.jsonl`, import.meta.url), "utf8");
  const transcript = join(session.cwd, "transcript.jsonl");
  const rejectedRollout = agent === "codex" && rejected;
  if (rejectedRollout) writeFileSync(transcript, "");
  for (const line of recording.trimEnd().split("\n")) {
    const entry: unknown = JSON.parse(line);
    if (!isSurveyEntry(entry)) throw new Error(`Invalid recording in ${file}`);
    if (
      rejectedRollout &&
      entry.source === "log" &&
      ["event_msg/task_started", "event_msg/task_complete"].includes(entry.name)
    ) {
      if (!(isRecord(entry.detail) && isRecord(entry.detail["payload"])))
        throw new Error("Invalid recorded task boundary");
      const payload = {
        ...entry.detail["payload"],
        turn_id: `turn-${turn}`,
        root_turn_id: `turn-${turn}`,
      };
      appendFileSync(transcript, `${JSON.stringify({ type: "event_msg", payload })}\n`);
    }
    if (entry.source !== "hook") continue;
    const startup = entry.name === "SessionStart" && agent === "codex" && turn === 1;
    if (!(startup || ["UserPromptSubmit", "Stop", "StopFailure"].includes(entry.name))) continue;
    if (!isRecord(entry.detail)) throw new Error(`Missing ${entry.name} hook in ${file}`);
    const reply = await pty.dispatchHook(session.elwoodSessionId, {
      ...entry.detail,
      cwd: session.cwd,
      session_id: "native-replay",
      transcript_path: transcript,
      ...hookId,
      ...(entry.name === "UserPromptSubmit" ? { prompt } : {}),
    });
    if (reply.exitCode !== 0) throw new Error(`Hook replay failed for ${entry.name}`);
  }
}

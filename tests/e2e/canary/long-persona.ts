/** Confirm the native CLI accepts its entire long startup persona before Stop (C-API-31).
 * The already resumable Claude conversation also checks its saved tool restrictions (C-API-32). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The canary worker calls these assertions inside its Node test.
import assert from "node:assert/strict";
import { isRecord } from "../../../src/core/predicates.ts";
import { type ClaudeSessionApi, resumeClaude, startClaude } from "../../../src/index.ts";
import { readSessionRecord } from "../../../src/state/store.ts";
import { longPersona } from "../../fixtures/long-persona.ts";
import { useExportingZdotdir } from "../exporting-zdotdir.ts";
import type { CodeMode } from "../survey/claude-survey.ts";
import type { CodexScenario } from "../survey/codex-survey.ts";
import { runThenStop } from "../survey/run.ts";
import { waitFor } from "../wait-for.ts";

const persona = longPersona("For this first turn only, reply exactly: ELWOOD_PERSONA_OK.");

/** The regular remember/recall turns still run on the same Codex session after its persona. */
export function withCodexPersona(scenario: CodexScenario): CodexScenario {
  return {
    ...scenario,
    start: { ...scenario.start, persona },
    async run(context) {
      const { recording } = context;
      await waitFor(
        () => recording.count("hook", "Stop") || undefined,
        "startup persona Stop",
        120_000,
      );
      const turn = recording
        .raw()
        .filter((e) => e.source === "hook" && (e.name === "UserPromptSubmit" || e.name === "Stop"));
      assert.deepEqual(
        turn.map((e) => e.name),
        ["UserPromptSubmit", "Stop"],
      );
      assert.ok(
        isRecord(turn[0]?.detail) && turn[0].detail["prompt"] === persona,
        "incomplete first persona",
      );
      await scenario.run(context);
    },
  };
}

/** Run in a separate scratch project, outside the auto-mode scenario's draft and resume. */
export async function verifyClaudePersonaResume(mode: CodeMode): Promise<void> {
  const { cleanup, makeProject } = await import("../helpers.ts");
  const { keepClaudeHomes } = await import("../claude-home.ts");
  const project = makeProject("claude");
  const codeMode = mode === "on" ? "1" : "0";
  const restore = useExportingZdotdir(
    project.cwd,
    `export CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=${codeMode}`,
  );
  const options = {
    cwd: project.cwd,
    stateDir: project.stateDir,
    autotrust: true,
    env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: codeMode },
  };
  let session: ClaudeSessionApi | undefined;
  let starts = 0;
  const turns: string[] = [];
  const sessionStart = (): undefined => {
    starts++;
  };
  async function checkPersona() {
    session = await startClaude({
      ...options,
      model: "haiku",
      permissionMode: "default",
      tools: ["Read", "Grep"],
      disallowedTools: ["Bash"],
      persona,
      hooks: {
        SessionStart: sessionStart,
        UserPromptSubmit: ({ prompt }) => {
          turns.push(prompt);
        },
        Stop: () => {
          turns.push("Stop");
        },
      },
    });
    await waitFor(() => turns.includes("Stop") || undefined, "startup persona Stop", 120_000);
    assert.equal(starts, 1);
    assert.equal(turns.length, 2);
    assert.ok(turns[0]?.includes(persona) && turns[1] === "Stop", "incomplete first persona");

    const id = session.elwoodSessionId;
    function checkPosture() {
      const launch = readSessionRecord(project.stateDir, id).claude?.launch;
      assert.equal(launch?.permissionMode, "default");
      assert.deepEqual(launch?.tools, ["Read", "Grep"]);
      assert.deepEqual(launch?.disallowedTools, ["Bash"]);
    }
    checkPosture();
    await session.stop();
    session = await resumeClaude({
      ...options,
      elwoodSessionId: id,
      hooks: { SessionStart: sessionStart },
    });
    await waitFor(() => starts > 1 || undefined, "resumed SessionStart", 60_000);
    checkPosture();
  }
  await runThenStop(checkPersona, () => cleanup(session).finally(restore), keepClaudeHomes);
}

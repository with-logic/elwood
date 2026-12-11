/** Witness where a pinned real Claude plain turn persisted its project and transcript (C-E2E-23). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The worker runs the checks inside its Node test.
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import type { RunningStage } from "../../../scripts/canary/stages.ts";
import { pathWithin } from "../../helpers/path-containment.ts";
import { defaultClaudeConfigDir, defaultClaudeTempDir } from "../claude-home.ts";
import { assertClaudeTempFolderUnder } from "../claude-temp.ts";
import { claudeTrustState } from "../survey/claude-scenarios.ts";
import type { ClaudeScenarioContext } from "../survey/claude-survey.ts";

/** The submit hook supplies the path of this very turn. Read only its real path, never its contents. */
export async function checkClaudePrivateOutput(
  context: ClaudeScenarioContext,
  run: (context: ClaudeScenarioContext) => Promise<void>,
  mark: (stage: RunningStage) => void,
) {
  let transcript: string | undefined;
  const off = context.session.on("hook", (event) => {
    if (event.hook_event_name === "UserPromptSubmit") transcript = event.transcript_path;
  });
  try {
    await run(context);
    mark("decision smoke: Claude private home");
    assert.ok(claudeTrustState(context.project.cwd).trustAccepted, "private project trust entry");
    assert.ok(transcript, "the turn provided its transcript path");
    assert.ok(statSync(transcript).isFile(), "the turn wrote a transcript file");
    assert.ok(
      pathWithin(realpathSync(join(defaultClaudeConfigDir, "projects")), realpathSync(transcript)),
      "the submitted turn wrote its transcript in the private config",
    );
    assertClaudeTempFolderUnder(defaultClaudeTempDir, context.project.cwd);
    const login = join(defaultClaudeConfigDir, ".credentials.json");
    // Token-only canary workers have no login file. A seeded login must be access-only.
    if (existsSync(login))
      assert.ok(
        !readFileSync(login, "utf8").includes("refreshToken"),
        "private login contained a refresh token",
      );
    mark("survey");
  } finally {
    off();
  }
}

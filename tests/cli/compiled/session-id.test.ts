/** Compiled CLI session listing, resume, trust, and output (PRD §12A.1–3, §12A.7–8). */
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { assert, expect, test } from "vitest";
import { cliAgents } from "../../../src/cli/types.ts";
import { isRecord } from "../../../src/core/predicates.ts";
import { realTmpRoot } from "../../helpers/real-tmp.ts";
import { tempDir } from "../../helpers/tmp.ts";
import { invoke } from "./invoke.ts";

// The two turns in each adapter's recorded resume survey.
const firstPrompt = "Reply with exactly OK and nothing else.";
const nextPrompt = "Reply with exactly AGAIN and nothing else.";
function isMilliseconds(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function workspace() {
  const cwd = realpathSync(tempDir("elwood-compiled-cli-"));
  const stateDir = join(cwd, "state");
  return { cwd, stateDir, common: ["--no-defaults", `--state-dir=${stateDir}`] };
}

function parseRecord(line: string) {
  const value: unknown = JSON.parse(line);
  assert(isRecord(value), "Expected a JSON object");
  return value;
}

test.each(
  cliAgents,
)("C-CLI-03 C-CLI-08 C-CLI-23 C-CLI-24 default-kept %s session can be listed and resumed across workspaces", (agent) => {
  const { cwd, common, stateDir } = workspace();
  const quiet = invoke(cwd, [`--agent=${agent}`, ...common, firstPrompt]);
  expect(quiet.stdout).toBe("OK\n");
  expect(quiet.stderr).toBe("");

  const listing = invoke(realTmpRoot, ["sessions", ...common, "--output=json"]);
  const listed = parseRecord(listing.stdout);
  const rows = listed["sessions"];
  assert(Array.isArray(rows) && rows.length === 1 && isRecord(rows[0]));
  const { id, createdAt, lastUsedAt } = rows[0];
  assert(typeof id === "string" && typeof createdAt === "string" && typeof lastUsedAt === "string");
  expect(listed).toEqual({
    schemaVersion: 1,
    type: "sessions",
    stateDir,
    sessions: [{ agent, cwd, resumable: true, live: false, id, createdAt, lastUsedAt }],
  });
  expect(Date.parse(createdAt)).toBeLessThanOrEqual(Date.parse(lastUsedAt));
  const table = invoke(realTmpRoot, ["sessions", ...common]);
  expect(table.stdout).toMatch(
    /^ID\s+AGENT\s+LIVE\s+RESUMABLE\s+LAST USED\s+CREATED\s+WORKSPACE\n/,
  );
  expect(table.stdout).toContain(id);

  const resumed = invoke(realTmpRoot, ["resume", id, ...common, "--show-session-id", nextPrompt]);
  expect(resumed.stdout).toBe("AGAIN\n");
  expect(resumed.stderr).toBe(`elwood: session ${id}\n`);

  const ephemeral = invoke(realTmpRoot, [
    `--resume=${id}`,
    ...common,
    "--ephemeral",
    "--output=json",
    nextPrompt,
  ]);
  expect(parseRecord(ephemeral.stdout)).toEqual({
    schemaVersion: 1,
    type: "result",
    sessionId: null,
    durationMs: expect.toSatisfy(isMilliseconds),
    agent,
    response: "AGAIN",
    cleanup: { action: "teardown", status: "succeeded" },
  });
  expect(existsSync(join(stateDir, "sessions", id))).toBe(false);
  const after = invoke(realTmpRoot, ["sessions", ...common]);
  expect(after.stdout).toBe("");
  expect(after.stderr).toContain(`No Elwood sessions in ${stateDir}`);
}, 60_000);

test.each(
  cliAgents,
)("C-CLI-10 C-CLI-11 C-CLI-27 new and resumed %s session IDs follow the selected output protocol", (agent) => {
  const { cwd, common } = workspace();
  const shown = invoke(cwd, [`--agent=${agent}`, ...common, "--show-session-id", firstPrompt]);
  expect(shown.stdout).toBe("OK\n");
  const match = /^elwood: session ([0-9a-f-]+)\n$/.exec(shown.stderr);
  if (!match) throw new Error(`Missing shown session ID: ${shown.stderr}`);
  const shownId = match[1]!;
  for (const output of ["json", "jsonl"] as const) {
    const options = [...common, "--show-session-id", `--output=${output}`];
    const first = invoke(cwd, [`--agent=${agent}`, ...options, "--keep", firstPrompt]);
    const resumed = invoke(realTmpRoot, ["resume", shownId, ...options, nextPrompt]);
    function checkKeptSession(run: ReturnType<typeof invoke>, response: string): string {
      expect(run.stderr).toBe("");
      expect(run.stdout).not.toContain("elwood: session");
      const lines = output === "json" ? [run.stdout] : run.stdout.trimEnd().split("\n");
      const frames = lines.map(parseRecord);
      const terminal = frames.at(-1);
      assert(
        terminal && typeof terminal["sessionId"] === "string" && terminal["sessionId"].length > 0,
      );
      const result = {
        schemaVersion: 1,
        type: "result",
        agent,
        response,
        sessionId: terminal["sessionId"],
        durationMs: expect.toSatisfy(isMilliseconds),
        cleanup: { action: "preserve", status: "succeeded" },
      };
      if (output === "json") {
        expect(terminal).toEqual(result);
      } else {
        // The survey turn emits two status changes and its assistant text before completion.
        const payloads = [
          { schemaVersion: 1, type: "status", status: "running" },
          { schemaVersion: 1, type: "status", status: "ready" },
          { schemaVersion: 1, type: "text", text: response },
          result,
        ];
        expect(frames).toEqual(
          payloads.map((payload, index) => ({
            ...payload,
            sequence: index + 1,
            elapsedMs: expect.toSatisfy(isMilliseconds),
          })),
        );
      }
      return terminal["sessionId"];
    }
    const newSessionId = checkKeptSession(first, "OK");
    expect(checkKeptSession(resumed, "AGAIN")).toBe(shownId);
    // The ID from the machine result is also usable across processes.
    const ephemeral = invoke(realTmpRoot, [
      "resume",
      newSessionId,
      ...common,
      "--ephemeral",
      "--show-session-id",
      nextPrompt,
    ]);
    expect(ephemeral.stdout).toBe("AGAIN\n");
    expect(ephemeral.stderr).toBe("");
  }
}, 60_000);

test("C-CLI-05 C-CLI-08 C-CLI-11 Claude workspace trust produces a blocked_prompt error and tears down ephemeral state", () => {
  const { cwd, common } = workspace();
  const result = invoke(
    cwd,
    ["--agent=claude", ...common, "--no-trust", "--ephemeral", "--output=json", firstPrompt],
    { expectedStatus: 1 },
  );
  expect(parseRecord(result.stdout)).toEqual({
    schemaVersion: 1,
    type: "error",
    sessionId: null,
    agent: "claude",
    response: "",
    durationMs: expect.toSatisfy(isMilliseconds),
    error: { code: "blocked_prompt", message: expect.stringContaining("workspace_trust") },
    cleanup: { action: "teardown", status: "succeeded" },
  });
});

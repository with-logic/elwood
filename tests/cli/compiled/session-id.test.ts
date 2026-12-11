/** Compiled headless CLI I/O and persisted identity (C-E2E-19, C-CLI-01/10–12/23/24/27). */
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { CliProgressRecord, CliTerminalRecord } from "../../../src/cli/output/types.ts";
import type { CliSessionListing } from "../../../src/cli/sessions/list.ts";
import { invoke } from "./invoke.ts";

// The two turns in each adapter's recorded resume survey.
const firstPrompt = "Reply with exactly OK and nothing else.";
const nextPrompt = "Reply with exactly AGAIN and nothing else.";
const adapters = ["claude", "codex"] as const;
const roots: string[] = [];

function workspace() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "elwood-compiled-cli-")));
  roots.push(cwd);
  const stateDir = join(cwd, "state");
  return { cwd, stateDir, common: ["--no-defaults", `--state-dir=${stateDir}`] };
}

afterEach(() => {
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});

/** Parsing the whole stream rejects launcher messages and terminal escapes in machine output. */
function results(stdout: string, output: "json" | "jsonl") {
  const lines = output === "json" ? [stdout] : stdout.trim().split("\n");
  const records = lines.map((line) => JSON.parse(line) as CliTerminalRecord | CliProgressRecord);
  return records.filter((record) => record.type === "result");
}

test.each(
  adapters,
)("default-kept %s session can be listed and resumed across workspaces", (agent) => {
  const { cwd, common, stateDir } = workspace();
  const elsewhere = tmpdir();
  const quiet = invoke(cwd, [`--agent=${agent}`, ...common, firstPrompt]);
  expect(quiet.stdout).toBe("OK\n");
  expect(quiet.stderr).toBe("");

  const listing = invoke(elsewhere, ["sessions", ...common, "--output=json"]);
  const listed = JSON.parse(listing.stdout) as { sessions: CliSessionListing[] };
  expect(listed).toMatchObject({
    schemaVersion: 1,
    type: "sessions",
    stateDir,
    sessions: [{ agent, cwd, resumable: true, live: false }],
  });
  const { id, createdAt, lastUsedAt } = listed.sessions[0]!;
  expect(id).toEqual(expect.any(String));
  expect(Date.parse(createdAt)).toBeLessThanOrEqual(Date.parse(lastUsedAt));
  const table = invoke(elsewhere, ["sessions", ...common]);
  expect(table.stdout).toMatch(
    /^ID\s+AGENT\s+LIVE\s+RESUMABLE\s+LAST USED\s+CREATED\s+WORKSPACE\n/,
  );
  expect(table.stdout).toContain(id);

  const resumed = invoke(elsewhere, ["resume", id, ...common, "--show-session-id", nextPrompt]);
  expect(resumed.stdout).toBe("AGAIN\n");
  expect(resumed.stderr).toBe(`elwood: session ${id}\n`);

  const ephemeral = invoke(elsewhere, [
    `--resume=${id}`,
    ...common,
    "--ephemeral",
    "--output=json",
    nextPrompt,
  ]);
  expect(JSON.parse(ephemeral.stdout)).toMatchObject({
    type: "result",
    agent,
    response: "AGAIN",
    cleanup: { action: "teardown" },
  });
  expect(existsSync(join(stateDir, "sessions", id))).toBe(false);
  const after = invoke(elsewhere, ["sessions", ...common]);
  expect(after.stdout).toBe("");
  expect(after.stderr).toContain(`No Elwood sessions in ${stateDir}`);
}, 60_000);

test.each(
  adapters,
)("new and resumed %s session IDs follow the selected output protocol", (agent) => {
  const { cwd, common } = workspace();
  const shown = invoke(cwd, [`--agent=${agent}`, ...common, "--show-session-id", firstPrompt]);
  expect(shown.stdout).toBe("OK\n");
  const match = /^elwood: session ([0-9a-f-]+)\n$/.exec(shown.stderr);
  if (!match) throw new Error(`Missing shown session ID: ${shown.stderr}`);
  const shownId = match[1]!;
  for (const output of ["json", "jsonl"] as const) {
    const options = [...common, "--show-session-id", `--output=${output}`];
    const first = invoke(cwd, [`--agent=${agent}`, ...options, "--keep", firstPrompt]);
    const kept = results(first.stdout, output);
    expect(kept).toEqual([
      expect.objectContaining({
        schemaVersion: 1,
        agent,
        response: "OK",
        sessionId: expect.any(String),
        cleanup: expect.objectContaining({ action: "preserve" }),
      }),
    ]);
    expect(first.stderr).toBe("");

    const resumed = invoke(tmpdir(), ["resume", shownId, ...options, nextPrompt]);
    expect(resumed.stderr).toBe("");
    expect(resumed.stdout).not.toContain("elwood: session");
    expect(results(resumed.stdout, output)).toEqual([
      expect.objectContaining({
        schemaVersion: 1,
        agent,
        response: "AGAIN",
        sessionId: shownId,
      }),
    ]);
    // The ID from the machine result is also usable across processes.
    const sessionId = kept[0]?.sessionId;
    if (!sessionId) throw new Error("Missing kept session ID");
    const ephemeral = invoke(tmpdir(), [
      "resume",
      sessionId,
      ...common,
      "--ephemeral",
      "--show-session-id",
      nextPrompt,
    ]);
    expect(ephemeral.stdout).toBe("AGAIN\n");
    expect(ephemeral.stderr).toBe("");
  }
}, 60_000);

test("Claude workspace trust produces a blocked_prompt error and tears down ephemeral state", () => {
  const { cwd, common } = workspace();
  const result = invoke(
    cwd,
    ["--agent=claude", ...common, "--no-trust", "--ephemeral", "--output=json", firstPrompt],
    { expectedStatus: 1 },
  );
  expect(JSON.parse(result.stdout)).toMatchObject({
    type: "error",
    error: { code: "blocked_prompt" },
    cleanup: { action: "teardown" },
  });
});

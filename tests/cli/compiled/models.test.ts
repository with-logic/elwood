/** C-CLI-26 compiled model output and cleanup for both native picker formats. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import type { AgentModelOption } from "../../../src/index.ts";
import { tempDir } from "../../helpers/tmp.ts";
import { invoke } from "./invoke.ts";

const preload = fileURLToPath(new URL("./model-preload.mjs", import.meta.url));

test.each([
  "claude",
  "codex",
] as const)("C-CLI-26 %s model rows survive compiled JSON and text output", (agent) => {
  const root = tempDir();
  const state = `--state-dir=${join(root, "state")}`;
  const env = { HOME: root, CODEX_HOME: root, CLAUDE_CONFIG_DIR: root };
  const models = (output: string) =>
    invoke(root, ["models", `--agent=${agent}`, "--no-defaults", state, `--output=${output}`], {
      preload,
      env,
    }).stdout;

  const json = models("json");
  expect(json).not.toContain("\u001b");
  const parsed = JSON.parse(json) as { models: AgentModelOption[] };
  expect(parsed).toMatchObject({ type: "models", schemaVersion: 2, agent });
  expect(parsed.models.length).toBeGreaterThanOrEqual(2);
  const currentId = agent === "claude" ? "claude-sonnet-5-5" : "gpt-6-astra";
  const defaultId = agent === "claude" ? "default" : "gpt-6-luna";
  expect(parsed.models.filter((row) => row.isCurrent).map((row) => row.id)).toEqual([currentId]);
  expect(parsed.models.filter((row) => row.isDefault).map((row) => row.id)).toEqual(
    agent === "claude" ? [defaultId] : [],
  );
  if (agent === "codex") {
    // Codex draws only a current marker. The next process must read this non-current default.
    expect(parsed.models).toContainEqual(
      expect.objectContaining({ id: defaultId, isCurrent: false }),
    );
    writeFileSync(join(root, "config.toml"), `model = "${defaultId}"\n`);
  }
  const table = models("text");
  expect(table).not.toContain("\u001b");
  expect(table).toMatch(/^CURRENT\s+ID\s+LABEL\s+DEFAULT\s+DESCRIPTION\n/);
  expect(
    table
      .split("\n")
      .filter((line) => line.startsWith("*"))
      .map((line) => line.slice(1).trim().split(/\s+/)[0]),
  ).toEqual([currentId]);
  const defaultIds = table
    .split("\n")
    .filter((line) => line.includes("(default)"))
    .map((line) => line.replace(/^\*/, "").trim().split(/\s+/)[0]);
  expect(defaultIds).toEqual([defaultId]);
  const listing = invoke(tempDir(), ["sessions", "--no-defaults", state, "--output=json"], { env });
  expect(JSON.parse(listing.stdout)).toMatchObject({ type: "sessions", sessions: [] });
});

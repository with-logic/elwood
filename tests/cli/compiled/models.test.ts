/** C-CLI-26 compiled model output and cleanup for both native picker formats. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { type CliAgent, cliAgents } from "../../../src/cli/types.ts";
import { tempDir } from "../../helpers/tmp.ts";
import { invoke } from "./invoke.ts";

const preload = fileURLToPath(new URL("./model-preload.mjs", import.meta.url));

const expectedPickers = {
  claude: {
    currentId: "claude-sonnet-5-5",
    defaultId: "default",
    configuredDefault: false,
    rows: [
      ["default", "Default"],
      ["claude-opus-5-5", "Opus 5.5"],
      ["claude-fable-5-2", "Fable 5.2"],
      ["claude-sonnet-5-5", "Sonnet 5.5"],
      ["claude-haiku-5-5", "Haiku 5.5"],
    ],
  },
  codex: {
    currentId: "gpt-6-astra",
    defaultId: "gpt-6-luna",
    configuredDefault: true,
    rows: [
      ["gpt-6-astra", "GPT-6-Astra"],
      ["gpt-6-luna", "GPT-6-Luna"],
      ["gpt-6-sol", "GPT-6-Sol"],
    ],
  },
} satisfies Record<
  CliAgent,
  {
    currentId: string;
    defaultId: string;
    configuredDefault: boolean;
    rows: [id: string, label: string][];
  }
>;

test.each(cliAgents)("C-CLI-26 %s model rows survive compiled JSON and text output", (agent) => {
  const root = tempDir();
  const state = `--state-dir=${join(root, "state")}`;
  const env = { HOME: root, CODEX_HOME: root, CLAUDE_CONFIG_DIR: root };
  const models = (output: "text" | "json") =>
    invoke(root, ["models", `--agent=${agent}`, "--no-defaults", state, `--output=${output}`], {
      preload,
      env,
    }).stdout;

  const json = models("json");
  expect(json).not.toContain("\u001b");
  const parsed: unknown = JSON.parse(json);
  const { currentId, defaultId, configuredDefault, rows } = expectedPickers[agent];
  expect(parsed).toEqual({
    type: "models",
    schemaVersion: 2,
    agent,
    models: rows.map(([id, label]) => ({
      id,
      label,
      raw: expect.stringContaining(label),
      description: expect.stringMatching(/\S/),
      isCurrent: id === currentId,
      isDefault: !configuredDefault && id === defaultId,
    })),
  });
  if (configuredDefault) {
    // Codex draws only a current marker. The next process must read this non-current default.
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

/** Executes exactly one required daily canary case in a separate Node test process (PRD §12). */
import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import test from "node:test";
import { canaryCases } from "./cases.ts";

// The e2e helpers discard CLAUDE_CODE_* nesting markers on import. Retain the
// worker's explicit sign-in for its PTY after the helpers install its private homes.
const login = process.env["CLAUDE_CODE_OAUTH_TOKEN"];
const { runCanaryCase } = await import("./run.ts");

test("C-E2E-57 surveys and verifies the selected real CLI decision", async (t) => {
  const selected = canaryCases.find(({ id }) => id === process.env["ELWOOD_CANARY_CASE"]);
  const binary = process.env["ELWOOD_CANARY_BINARY"];
  const version = process.env["ELWOOD_CANARY_VERSION"];
  assert.ok(selected, "unknown canary case");
  assert.ok(binary && isAbsolute(binary), "the canary requires an absolute CLI path");
  assert.ok(version, "the canary requires the installed version");
  if (selected.agent === "claude" && login) process.env["CLAUDE_CODE_OAUTH_TOKEN"] = login;
  await runCanaryCase(selected, binary, version, (stage) => t.diagnostic(stage));
});

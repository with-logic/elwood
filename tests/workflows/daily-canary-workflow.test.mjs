/** Exercise the credential gate and failure notification without a network call (PRD §12). */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const workflow = readFileSync(
  new URL("../../.github/workflows/daily-canary.yml", import.meta.url),
  "utf8",
);
function scriptAfter(marker) {
  const start = workflow.indexOf(marker);
  if (start < 0) throw new Error(`Missing workflow marker ${marker}`);
  const script = / {8}run: \|\n((?: {10}.*\n)+)/u.exec(workflow.slice(start))?.[1];
  if (!script) throw new Error(`Missing workflow script after ${marker}`);
  return script.replace(/^ {10}/gmu, "");
}

test("C-E2E-57 only trusted scheduled runs execute the same sharded local command", () => {
  assert.match(workflow, /on:\n {2}schedule:\n {4}- cron: '[^']+'\n\n/u);
  assert.doesNotMatch(workflow, /pull_request|workflow_dispatch/u);
  assert.match(workflow, /npm run canary -- --agent "\$AGENT" --shard "\$SHARD"/u);
  const verifyStep = workflow
    .split("      - name: Run isolated survey and smoke cases")[1]
    ?.split("\n      - ")[0];
  assert.ok(verifyStep);
  assert.match(workflow, /^ {6}codex: \$\{\{ steps\.versions\.outputs\.codex \}\}$/mu);
  assert.match(
    verifyStep,
    /^ +ELWOOD_CANARY_CODEX_VERSION: \$\{\{ needs\.prepare\.outputs\.codex \}\}$/mu,
  );
  assert.match(workflow, /fail-fast: false/u);
  assert.match(workflow, /always\(\) && needs\.prepare\.outputs\.enabled != 'false'/u);
  assert.match(workflow, /if: steps\.configured\.outputs\.send == 'true'/u);
  assert.match(workflow, /needs\.prepare\.outputs\.enabled == 'true'/u);
  assert.match(
    workflow,
    /needs\.prepare\.result != 'success' \|\| needs\.verify\.result != 'success'/u,
  );
});

test("C-E2E-57 each missing credential skips the canary and identifies its secret", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "canary-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const flags = [
    "ELWOOD_CANARY_CLAUDE_TOKEN",
    "ELWOOD_CANARY_CODEX_AUTH_JSON",
    "ELWOOD_CANARY_SLACK_WEBHOOK",
  ];
  for (const missing of [...flags, undefined]) {
    const output = join(dir, "output");
    writeFileSync(output, "");
    const run = spawnSync("bash", ["-eu", "-c", scriptAfter("id: credentials")], {
      encoding: "utf8",
      env: {
        GITHUB_OUTPUT: output,
        ...Object.fromEntries(flags.map((key) => [key, key === missing ? "false" : "true"])),
      },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(readFileSync(output, "utf8").trim(), `enabled=${missing === undefined}`);
    if (missing) assert.ok(run.stdout.includes(missing));
  }
});

test("C-E2E-57 an unavailable release fails preparation and preserves the other version for Slack", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "canary-resolution-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, "output");
  const run = spawnSync(
    "bash",
    [
      "-eu",
      "-c",
      `curl() { echo unavailable; }
npm() { echo 0.175.0; }
${scriptAfter("id: versions")}`,
    ],
    { encoding: "utf8", env: { GITHUB_OUTPUT: output } },
  );
  assert.equal(run.status, 1, run.stderr);
  assert.equal(readFileSync(output, "utf8"), "codex=0.175.0\n");
});

test("C-E2E-57 an early runner failure rechecks credentials before alerting", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "canary-alert-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const configured of ["true", "false"]) {
    const output = join(dir, configured);
    const run = spawnSync("bash", ["-eu", "-c", scriptAfter("id: configured")], {
      encoding: "utf8",
      env: { CONFIGURED: configured, GITHUB_OUTPUT: output },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(readFileSync(output, "utf8"), `send=${configured}\n`);
  }
});

test("C-E2E-57 the Slack payload identifies both versions and the Actions run", () => {
  const result = spawnSync(
    "bash",
    ["-eu", "-o", "pipefail", "-c", `curl() { cat; }\n${scriptAfter("name: Notify")}`],
    {
      env: {
        PATH: process.env.PATH,
        CLAUDE: "2.1.341",
        CODEX: "0.175.0",
        RUN_URL: "https://example.invalid/run",
        WEBHOOK: "unused",
      },
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const { text } = JSON.parse(result.stdout);
  for (const field of ["Claude Code 2.1.341", "Codex 0.175.0", "https://example.invalid/run"])
    assert.ok(text.includes(field));
});

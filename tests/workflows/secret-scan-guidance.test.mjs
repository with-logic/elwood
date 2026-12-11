/** Checks PR guidance routing and public output for PRD §16 secret scanning. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { workflow } from "./secret-scan-fixture.mjs";

test("the ordinary PR scan handles findings and skipped or failed scans", () => {
  assert.match(workflow, /^ {2}pull_request:$/mu);
  assert.doesNotMatch(workflow, /pull_request_target|allow-unsafe-pr-checkout/u);
  assert.match(
    workflow,
    /if: always\(\) && github.event_name == 'pull_request' && steps.scan.outcome != 'success'/u,
  );
  assert.match(
    workflow,
    /SAME_REPO: \$\{\{ github.event.pull_request.head.repo.full_name == github.repository \}\}/u,
  );
});

for (const [scenario, sameRepo, currentHead, count, calls] of [
  ["fork finding", "false", "scanned", "1", ""],
  ["same-repository finding", "true", "scanned", "1", "lookup\ncomment\n"],
  ["same-repository scan error", "true", "scanned", "", "lookup\ncomment\n"],
  ["superseded scan", "true", "new-head", "1", "lookup\n"],
  ["closed PR", "true", "", "1", "lookup\n"],
]) {
  test(`guidance for a ${scenario}`, (t) => {
    const dir = mkdtempSync(join(tmpdir(), "elwood-pr-guidance-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const body = workflow
      .match(
        /- name: Explain findings or scan errors on the PR\n[\s\S]*?run: \|\n([\s\S]*?)(?=^ {6}- name:)/mu,
      )[1]
      .replace(/^ {10}/gmu, "");
    const gh = `gh() {
      case "$1 $2" in
        "api repos/owner/repo/pulls/5")
          [[ "$3" == --jq && "$4" == 'select(.state == "open") | .head.sha' ]] || return 2
          echo lookup >> calls
          echo "$CURRENT_HEAD" ;;
        "pr comment")
          [[ "$3" == 5 && "$4" == --repo && "$5" == owner/repo && "$6" == --body-file ]] || return 2
          echo comment >> calls
          cat "$7" > comment ;;
        *) return 2 ;;
      esac
    }`;
    const result = spawnSync("bash", ["-ec", `touch calls\n${gh}\n${body}`], {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        SAME_REPO: sameRepo,
        CURRENT_HEAD: currentHead,
        SCAN_HEAD: "scanned",
        PR_NUMBER: "5",
        FINDING_COUNT: count,
        GITHUB_STEP_SUMMARY: join(dir, "summary"),
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: "owner/repo",
        GITHUB_RUN_ID: "123",
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const summary = readFileSync(join(dir, "summary"), "utf8");
    assert.match(summary, /Real credential/u);
    assert.match(summary, /Scanner error/u);
    assert.ok(summary.includes(`${count || "unknown"} potential finding(s)`));
    assert.equal(result.stdout, summary);
    assert.equal(readFileSync(join(dir, "calls"), "utf8"), calls);
    if (calls.includes("comment"))
      assert.equal(readFileSync(join(dir, "comment"), "utf8"), summary);
  });
}

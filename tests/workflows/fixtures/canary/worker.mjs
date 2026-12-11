/** Offline PRD §12 scenario worker. */
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const env = process.env;
const id = env.ELWOOD_CANARY_CASE;
const agent = id.split("/")[0];
const mark = (name) => join(process.cwd(), name);
test("fixture", { skip: existsSync(mark("skip")) }, async () => {
  assert.ok(existsSync(env.ELWOOD_CANARY_BINARY));
  assert.equal(env.ELWOOD_CANARY_VERSION, agent === "claude" ? "2.0.1" : "0.1.2");
  assert.equal(env.GITHUB_OUTPUT, undefined);
  assert.equal(env.SLACK_WEBHOOK_URL, undefined);
  if (agent === "claude") {
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, "fixture");
    assert.equal(existsSync(join(env.CODEX_HOME, "auth.json")), false);
  } else {
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
    assert.equal(readFileSync(join(env.CODEX_HOME, "auth.json"), "utf8"), "test auth");
  }
  writeFileSync(mark(id.replaceAll("/", "-")), String(process.pid));
  if (existsSync(mark("rendezvous"))) {
    const deadline = Date.now() + 3000;
    while (!(existsSync(mark("codex-one")) && existsSync(mark("claude-one-on")))) {
      assert.ok(Date.now() < deadline);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  console.log("private output marker");
  if (existsSync(mark("fail")) && id === "claude/one/on") throw new Error("private output marker");
});

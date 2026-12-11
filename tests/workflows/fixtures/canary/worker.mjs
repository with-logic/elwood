/** Offline PRD §12 scenario worker. */
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const env = process.env;
const id = env.ELWOOD_CANARY_CASE;
const agent = id.split("/")[0];
const mark = (name) => join(process.cwd(), name);
test("fixture", { skip: existsSync(mark("skip")) }, async (t) => {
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
  if (id === "codex/queued" && existsSync(mark("rendezvous"))) {
    assert.ok(
      existsSync(mark("first-failure")),
      "queued worker started before a slot was released",
    );
  }
  writeFileSync(mark(id.replaceAll("/", "-")), String(process.pid));
  if (existsSync(mark("rendezvous"))) {
    // The first failure frees a slot. Keep the five other workers busy until the seventh starts.
    const waitingFor = id === "claude/one/on" ? "codex-one" : "codex-queued";
    const deadline = Date.now() + 12000;
    while (!existsSync(mark(waitingFor))) {
      assert.ok(Date.now() < deadline);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  if (id === "claude/startup-trust/off" && existsSync(mark("hold-workspace-open"))) {
    // Bound the negative path too: without force-exit, the worker exits only after this fires.
    const handle = setInterval(() => {
      writeFileSync(mark("handle-expired"), "");
      clearInterval(handle);
    }, 5_000);
    t.diagnostic("decision smoke: Claude workspace cleanup");
    throw new Error("private output marker");
  }
  console.log("private output marker");
  if (existsSync(mark("fail"))) {
    const stage = {
      "claude/one/on": "decision smoke: missing hook/Stop",
      "claude/startup-trust/off": "survey: missing session-log record",
      "codex/two": "private output marker",
    }[id];
    if (stage) {
      if (id === "claude/one/on") writeFileSync(mark("first-failure"), "");
      t.diagnostic(stage);
      throw new Error("private output marker");
    }
  }
});

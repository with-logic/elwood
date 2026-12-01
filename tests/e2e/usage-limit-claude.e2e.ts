/** Native Claude quota warnings from an isolated loopback gateway (PRD §5.4, C-API-68). */
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import type { ElwoodActivityEvent, ElwoodWarningEvent } from "../../src/index.ts";
import { openClaudeLoopback } from "./claude-loopback-session.ts";
import { fixtureGateway } from "./claude-quota-loopback.ts";
import { waitFor } from "./wait-for.ts";

const enabled = process.env["ELWOOD_NATIVE_CLAUDE_QUOTA_PROOF"] === "1";
const release = "2.1.332";
const binaryOverride = process.env["ELWOOD_NATIVE_CLAUDE_QUOTA_BINARY"] || undefined;
const binary = binaryOverride
  ? resolve(binaryOverride)
  : join(homedir(), ".local/share/claude/versions", release);
const nativeLimitType = "seven_day_overage_included";
const prompt = "Synthetic quota test prompt";

type QuotaWarning = Extract<ElwoodWarningEvent, { code: "usage_limit_reached"; agent: "claude" }>;

// Run alone with ELWOOD_NATIVE_CLAUDE_QUOTA_PROOF=1 and node --test on this file.
// The standard e2e credential preloads are unnecessary for this loopback-only test.
test("C-API-68 a real Claude usage-cap rejection emits a structured warning and activity", {
  skip: enabled ? false : "set ELWOOD_NATIVE_CLAUDE_QUOTA_PROOF=1 for the pinned local Claude",
  timeout: 55_000,
}, async () => {
  const requests: string[] = [];
  const resetsAt = Math.floor(Date.now() / 1_000) + 14_400;
  const gateway = fixtureGateway(resetsAt, requests, nativeLimitType);
  const { session, home, close } = await openClaudeLoopback(gateway, {
    binary,
    release,
    allowOtherVersion: binaryOverride !== undefined,
  });
  try {
    const warnings: QuotaWarning[] = [];
    const activities: ElwoodActivityEvent[] = [];
    let turnId: string | undefined;
    session.on("hook", (event) => {
      if (event.hook_event_name !== "UserPromptSubmit" || event.prompt !== prompt) return;
      const id = event["prompt_id"];
      if (typeof id === "string") turnId = id;
    });
    session.on("warning", (event) => {
      if (event.agent === "claude" && event.code === "usage_limit_reached") warnings.push(event);
    });
    session.on("activity", (event) => {
      if (event.kind === "warning" && event.label === "usage_limit_reached") activities.push(event);
    });
    await waitFor(
      () => session.status === "ready" || undefined,
      "isolated Claude readiness",
      15_000,
    );
    await session.sendMessage(prompt);
    const warning = await waitFor(() => warnings[0], "the native Claude quota warning", 20_000);
    assert.ok(turnId);
    assert.equal(warning.elwoodSessionId, session.elwoodSessionId);
    assert.equal(warning.turnId, turnId);
    assert.equal(warning.nativeLimitType, nativeLimitType);
    assert.equal(warning.limitName, "Fable");
    assert.equal(warning.resetsAtUnixSeconds, resetsAt);
    assert.match(warning.message, /You've hit your Fable limit/u);
    assert.equal(warning.source, "transcript");
    assert.ok(warning.transcriptPath.startsWith(`${home}/projects/`));
    assert.equal(warnings.length, 1);
    assert.equal(activities.length, 1);
    assert.deepEqual(activities[0]?.raw, warning);
    assert.equal(requests.length, 1);
  } finally {
    await close();
  }
});

/**
 * Real Claude and Codex delivery receipts for low-level sends (C-E2E-32, C-API-73, PRD §5.4).
 * A bogus model is refused before quota is consumed, while each CLI still fires the submit
 * hook that delivers the receipt. Caller terminal input ends tracking, so a later send's
 * receipt is untracked. Each test reports, as a diagnostic, how long after the send resolved
 * the submit hook and the receipt arrived.
 */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: proveReceipts owns the checks both CLIs share.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { claudeEmptyInputFrame } from "../../src/claude/composer/empty-input.ts";
import {
  type CodexSessionApi,
  type ElwoodAgentSession,
  type ElwoodDeliveryEvent,
  startClaude,
  startCodex,
} from "../../src/index.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import {
  bogusClaudeModel,
  bogusCodexModel,
  cleanup,
  codexAuthMissing,
  e2eTimeoutMs,
  makeProject,
  sandboxedCodexHome,
  skipIf,
  skipReason,
  skipTurns,
} from "./helpers.ts";
import { waitFor } from "./wait-for.ts";

/** Record receipts and the hook-sourced user messages that carry a caller ID, in order. */
function record(session: ElwoodAgentSession) {
  const order: string[] = [];
  const receipts: { readonly event: ElwoodDeliveryEvent; readonly at: number }[] = [];
  const submits: { readonly turnId: string; readonly at: number }[] = [];
  session.on("delivery", (event) => {
    order.push(`delivery ${event.sendId}`);
    receipts.push({ event, at: Date.now() });
  });
  // The submit hook publishes this activity, under its native turn or prompt ID.
  session.on("activity", (event) => {
    if (event.kind !== "user_message" || event.sendId === undefined) return;
    order.push(`user_message ${event.sendId}`);
    submits.push({ turnId: event.turnId, at: Date.now() });
  });
  return { order, receipts, submits };
}

/** One tracked send is delivered under its hook's ID; a send after caller input is untracked. */
async function proveReceipts(
  t: TestContext,
  session: ElwoodAgentSession,
  agent: "claude" | "codex",
) {
  const seen = record(session);
  await session.sendMessage(`ELWOOD receipt for ${agent}\nsecond line`, { sendId: "tracked" });
  const resolvedAt = Date.now();
  const receipt = await waitFor(() => seen.receipts[0], "the tracked send's receipt", 30_000);
  const submit = seen.submits[0];
  assert.ok(submit, "the submit hook arrived before the receipt");
  assert.deepEqual(receipt.event, {
    elwoodSessionId: session.elwoodSessionId,
    agent,
    sendId: "tracked",
    outcome: "delivered",
    turnId: submit.turnId,
  });
  assert.deepEqual(seen.order, ["user_message tracked", "delivery tracked"]);
  t.diagnostic(
    `${agent}: resolve→UserPromptSubmit ${submit.at - resolvedAt} ms, resolve→receipt ${receipt.at - resolvedAt} ms`,
  );
  await session.waitForStatus((status) => status === "ready", 60_000);
  await session.sendKeys("x");
  await session.sendMessage("ELWOOD after caller input", { sendId: "after-input" });
  const later = await waitFor(() => seen.receipts[1], "the later send's receipt", 30_000);
  assert.deepEqual(later.event, {
    elwoodSessionId: session.elwoodSessionId,
    agent,
    sendId: "after-input",
    outcome: "unconfirmed",
    reason: "untracked",
  });
}

test("C-E2E-32 real Claude delivery receipts follow its submit hook", {
  skip: skipIf(skipReason("claude"), skipTurns),
  timeout: e2eTimeoutMs + 30_000,
}, async (t) => {
  const project = makeProject("claude");
  const session = await startClaude({
    cwd: project.cwd,
    stateDir: project.stateDir,
    model: bogusClaudeModel,
    permissionMode: "bypassPermissions",
    autotrust: true,
  });
  try {
    // Tracking needs a composer Elwood has proven empty.
    await waitFor(
      () => (session.status === "ready" ? claudeEmptyInputFrame(session.terminal) : undefined),
      "verified empty composer",
      60_000,
    );
    await proveReceipts(t, session, "claude");
  } finally {
    await cleanup(session);
  }
});

test("C-E2E-32 real Codex delivery receipts follow its submit hook", {
  skip: skipIf(skipReason("codex"), skipTurns, codexAuthMissing()),
  timeout: e2eTimeoutMs + 30_000,
}, async (t) => {
  const project = makeProject("codex");
  const sandbox = sandboxedCodexHome(project, "check_for_update_on_startup = false\n");
  const launches = codexLaunches();
  let session: CodexSessionApi | undefined;
  await runCodexTest({ sessions: () => [session], sandbox, launches }, async () => {
    session = await launches.track(
      startCodex({
        cwd: project.cwd,
        stateDir: project.stateDir,
        model: bogusCodexModel,
        sandbox: "read-only",
        approvalPolicy: "never",
        autotrust: true,
      }),
    );
    await session.waitForStatus((status) => status === "ready", 60_000);
    await proveReceipts(t, session, "codex");
  });
});

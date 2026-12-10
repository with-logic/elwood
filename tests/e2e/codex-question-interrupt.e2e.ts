/**
 * Real Codex 0.175.0: a person interrupts a question Codex asked before it wrote any reply, so
 * only the `■ Conversation interrupted` row sits between the wrapped prompt and the idle
 * composer. The next message must still be delivered. Implements C-E2E-55 (PRD §5.3, C-ATTN-02).
 *
 * The model sometimes asks with the non-blocking `request_user_input_async` tool although the
 * prompt names the blocking one. Elwood reports that question as queued, which is correct but not
 * the case this proves, so such a launch is torn down and a fresh one started, up to
 * `maxLaunches`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { type CodexSessionApi, type ElwoodQuestionEvent, startCodex } from "../../src/index.ts";
import { sendWithin, waitForCondition } from "./bounded-steps.ts";
import { smallModelCodexConfig } from "./codex-small-model-config.ts";
import { codexLaunches, runCodexTest, teardownOrKillCodex } from "./codex-test-end.ts";
import { codexAuthMissing, makeProject, skipIf, skipReason, skipTurns } from "./helpers.ts";
import { installedCodexBinary, pinCodexBinary } from "./pinned/codex.ts";
import { sandboxedCodexHome } from "./scratch.ts";
import { waitFor } from "./wait-for.ts";

const version = "0.175.0";
const binary = installedCodexBinary(version);
const CODEX_CONFIG = smallModelCodexConfig;
// Long enough to wrap at 70 columns, so the prompt's continuation rows sit above the banner.
const questionPrompt =
  'Call the BLOCKING request_user_input tool exactly once. Ask exactly one question: id "color", ' +
  'header "Color", question "Which color?", options Amber (description Warm) and Blue ' +
  "(description Cool). Do not inspect files, use other tools, or write anything before it.";
/**
 * Launches in all, the first included, before failing when every one asks with the non-blocking
 * tool. The model did so in 1 of 17 runs, so three in a row points at a change, not chance.
 */
const maxLaunches = 3;
// Each step's own bound, so a stalled step fails under its label before the test's timeout.
const readyMs = 60_000;
const planModeMs = 15_000;
const questionMs = 90_000;
const bannerMs = 30_000;
const sendMs = 60_000;
const replyMs = 90_000;
/** Start, teardown and cleanup, which the step bounds do not cover; per launch and at the end. */
const overheadMs = 30_000;

test(`C-E2E-55 real Codex ${version} takes the next message after a question is interrupted`, {
  skip: skipIf(
    skipReason("codex"),
    skipTurns,
    codexAuthMissing(),
    binary === undefined && `requires the installed standalone Codex ${version}`,
  ),
  timeout:
    maxLaunches * (readyMs + planModeMs + questionMs + overheadMs) +
    bannerMs +
    sendMs +
    replyMs +
    overheadMs,
}, async (t) => {
  if (binary === undefined) throw new Error(`Codex ${version} is not installed.`);
  t.after(pinCodexBinary(binary));
  const project = makeProject("codex");
  const sandbox = sandboxedCodexHome(project, CODEX_CONFIG);
  const launches = codexLaunches();
  let session: CodexSessionApi | undefined;
  await runCodexTest({ sessions: () => [session], sandbox, launches }, async () => {
    /** Starts Codex until the model asks with the blocking tool, at most `maxLaunches` times. */
    const startWithBlockingQuestion = async (): Promise<CodexSessionApi> => {
      for (let launch = 1; ; launch += 1) {
        const started = await launches.track(
          startCodex({
            cwd: project.cwd,
            stateDir: project.stateDir,
            sandbox: "read-only",
            approvalPolicy: "never",
            autotrust: true,
            initialSize: { cols: 70, rows: 40 },
          }),
        );
        session = started;
        const { delivery } = (await raiseQuestionInPlanMode(started)).request;
        if (delivery === "blocking") return started;
        if (delivery !== "queued") {
          const unexpected: never = delivery;
          throw new Error(`Unexpected question delivery: ${String(unexpected)}`);
        }
        // A queued question means the model called request_user_input_async: start afresh.
        const planMode = screenRowsOf(started).some((row) => row.includes("Plan mode"));
        const next = launch < maxLaunches ? "starting a fresh session" : "no launches left";
        t.diagnostic(
          `launch ${launch} of ${maxLaunches}: Codex asked with request_user_input_async, ` +
            `Plan mode ${planMode ? "still shown" : "no longer shown"}; ${next}`,
        );
        const failures = await teardownOrKillCodex(started);
        if (failures.length > 0) throw new AggregateError(failures, "Codex teardown failed");
        session = undefined;
        if (launch === maxLaunches)
          throw new Error(
            `Codex asked with request_user_input_async, not the blocking request_user_input, in all ${maxLaunches} launches`,
          );
      }
    };
    const live = await startWithBlockingQuestion();
    const screenRows = () => screenRowsOf(live);
    const isConversationInterruptedBanner = (row: string) =>
      row.startsWith("■ Conversation interrupted");
    await live.sendKeys("\u001b");
    await waitForCondition(
      live,
      () => screenRows().some(isConversationInterruptedBanner),
      "interrupt banner",
      bannerMs,
    );
    // The case this proves: nothing but the wrapped prompt above the banner. Any cell there, such
    // as a reply or a question Codex committed, starts at column 0 and bounds the prompt on main.
    // Read back without whitespace, the rows from the prompt to the banner are the prompt itself.
    const rows = screenRows();
    const bannerAt = rows.findIndex(isConversationInterruptedBanner);
    const promptAt = rows.slice(0, bannerAt).findLastIndex((row) => row.startsWith("› Call"));
    const promptRows = rows.slice(promptAt, bannerAt).filter((row) => row !== "");
    const withoutWhitespace = (text: string) => text.replace(/\s+/g, "");
    const onlyWrappedPromptAboveBanner =
      promptAt >= 0 &&
      promptRows.length > 1 &&
      promptRows.slice(1).every((row) => row.startsWith("  ")) &&
      withoutWhitespace(promptRows.join("").slice("› ".length)) ===
        withoutWhitespace(questionPrompt);
    assert.ok(
      onlyWrappedPromptAboveBanner,
      // Rows and counts only: the frame holds the conversation, which a failure should not print.
      `expected only the wrapped prompt above the banner (prompt row ${promptAt}, banner row ${bannerAt}, ${promptRows.length} prompt rows)`,
    );
    // A host's message waits for the question's input hold; it must be written, and answered.
    const reply = "ELWOOD_AFTER_INTERRUPT";
    await sendWithin(live, `Reply with exactly ${reply} and nothing else.`, "the message", sendMs);
    await waitForCondition(live, () => screenRows().includes(`• ${reply}`), "the reply", replyMs);
  });
});

/**
 * Waits for the session to be ready, switches it to Plan mode and prompts Codex to ask the
 * question; resolves with the first question raised, blocking or queued.
 */
async function raiseQuestionInPlanMode(live: CodexSessionApi): Promise<ElwoodQuestionEvent> {
  const questions: ElwoodQuestionEvent[] = [];
  live.on("question", (event) => questions.push(event));
  await live.waitForStatus((status) => status === "ready", readyMs);
  // Codex offers request_user_input in Plan mode; Shift+Tab switches to it.
  await live.sendKeys("\u001b[Z");
  await waitForCondition(
    live,
    () => screenRowsOf(live).some((row) => row.includes("Plan mode")),
    "Plan mode",
    planModeMs,
  );
  await live.sendPrompt(questionPrompt);
  return waitFor(() => questions.find((event) => event.phase === "raised"), "question", questionMs);
}

/** The session's screen rows, each with its trailing whitespace trimmed. */
function screenRowsOf(session: CodexSessionApi): string[] {
  return session.terminal.snapshot().lines.map((line) => line.trimEnd());
}

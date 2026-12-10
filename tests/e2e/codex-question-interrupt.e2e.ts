/**
 * Real Codex 0.175.0: a person interrupts a question Codex asked before it wrote any reply, so
 * only the `■ Conversation interrupted` row sits between the wrapped prompt and the idle
 * composer. The next message must still be delivered. Implements C-E2E-55 (PRD §5.3, C-ATTN-02).
 *
 * The model sometimes asks with the non-blocking `request_user_input_async` tool although the
 * prompt names the blocking one. Elwood reports that question as queued, which is correct but not
 * the case this proves, so such a launch is torn down and a fresh one started, up to `launches`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { type CodexSessionApi, type ElwoodQuestionEvent, startCodex } from "../../src/index.ts";
import { sendWithin, waitForCondition } from "./bounded-steps.ts";
import { codexLaunches, runCodexTest, teardownOrKillCodex } from "./codex-test-end.ts";
import { codexAuthMissing, makeProject, skipIf, skipReason, skipTurns } from "./helpers.ts";
import { installedCodexBinary, pinCodexBinary } from "./pinned/codex.ts";
import { sandboxedCodexHome } from "./scratch.ts";
import { waitFor } from "./wait-for.ts";

const version = "0.175.0";
const binary = installedCodexBinary(version);
const CODEX_CONFIG =
  'model = "gpt-6-luna"\nmodel_reasoning_effort = "low"\ncheck_for_update_on_startup = false\n';
// Long enough to wrap at 70 columns, so the prompt's continuation rows sit above the banner.
const questionPrompt =
  'Call the BLOCKING request_user_input tool exactly once. Ask exactly one question: id "color", ' +
  'header "Color", question "Which color?", options Amber (description Warm) and Blue ' +
  "(description Cool). Do not inspect files, use other tools, or write anything before it.";
/** Fresh sessions to try before failing, when the model asks with the non-blocking tool. */
const launches = 3;

test(`C-E2E-55 real Codex ${version} takes the next message after a question is interrupted`, {
  skip: skipIf(
    skipReason("codex"),
    skipTurns,
    codexAuthMissing(),
    binary === undefined && `requires the installed standalone Codex ${version}`,
  ),
  timeout: launches * 120_000 + 240_000,
}, async (t) => {
  if (binary === undefined) throw new Error(`Codex ${version} is not installed.`);
  t.after(pinCodexBinary(binary));
  const project = makeProject("codex");
  const sandbox = sandboxedCodexHome(project, CODEX_CONFIG);
  const tracked = codexLaunches();
  let session: CodexSessionApi | undefined;
  await runCodexTest({ sessions: () => [session], sandbox, launches: tracked }, async () => {
    /** Starts Codex until the model asks with the blocking tool, at most `launches` times. */
    const startWithBlockingQuestion = async (): Promise<CodexSessionApi> => {
      for (let launch = 1; ; launch += 1) {
        const started = await tracked.track(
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
        const raised = await askQuestion(started);
        if (raised.request.delivery === "blocking") return started;
        // A queued question means the model called request_user_input_async: start afresh.
        const failures = await teardownOrKillCodex(started);
        if (failures.length > 0) throw new AggregateError(failures, "Codex teardown failed");
        session = undefined;
        if (launch === launches)
          throw new Error(
            `Codex asked with request_user_input_async, not the blocking request_user_input, in all ${launches} launches`,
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
      30_000,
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
    await sendWithin(live, `Reply with exactly ${reply} and nothing else.`, "the message", 60_000);
    await waitForCondition(live, () => screenRows().includes(`• ${reply}`), "the reply", 90_000);
  });
});

/** Switches a ready session to Plan mode and asks the question; resolves once it is raised. */
async function askQuestion(live: CodexSessionApi): Promise<ElwoodQuestionEvent> {
  const questions: ElwoodQuestionEvent[] = [];
  live.on("question", (event) => questions.push(event));
  await live.waitForStatus((status) => status === "ready", 60_000);
  // Codex offers request_user_input in Plan mode; Shift+Tab switches to it.
  await live.sendKeys("\u001b[Z");
  await waitForCondition(
    live,
    () => screenRowsOf(live).some((row) => row.includes("Plan mode")),
    "Plan mode",
    15_000,
  );
  await live.sendPrompt(questionPrompt);
  return waitFor(() => questions.find((event) => event.phase === "raised"), "question", 90_000);
}

/** The session's screen rows, without trailing blanks. */
function screenRowsOf(session: CodexSessionApi): string[] {
  return session.terminal.snapshot().lines.map((line) => line.trimEnd());
}

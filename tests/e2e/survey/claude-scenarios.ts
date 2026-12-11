/**
 * The Claude scenarios of the signal survey (C-E2E-56, PRD §12). Each drives one kind of turn and
 * waits on the signal it is about with a soft bound (`waits.ts`). The AskUserQuestion scenario
 * answers the question by pressing Enter on its first option, without Elwood's question API, and
 * records whether the tool's result and the turn's end followed.
 */

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { CanaryCheckFailure } from "../../../scripts/canary/stages.ts";
import { isRecord } from "../../../src/core/predicates.ts";
import { bogusClaudeModel } from "../bogus-models.ts";
import { parseGlobalConfig } from "../claude-global-config.ts";
import type { ClaudeScenario, ClaudeScenarioContext } from "./claude-survey.ts";
import { recallPrompt, rememberMarker, requireMarkerReply } from "./marker-reply.ts";
import { claudeRejectedPaste } from "./rejected-prompt.ts";
import {
  answerTrust,
  escapeToTurnEnd,
  recordModelsUsed,
  sendPrompt,
  type TurnEnd,
  turn,
} from "./steps.ts";
import { awaitSignal, named, settle, timedOutStep, until } from "./waits.ts";

const turnEnd: TurnEnd = {
  source: "hook",
  name: /^(Stop|StopFailure)$/,
  label: "hook:Stop-or-StopFailure",
};

/** One prompted turn, ended by a Stop or StopFailure hook. */
const claudeTurn = (context: ClaudeScenarioContext, prompt: string, ms?: number) =>
  turn(context, turnEnd, prompt, ms);

/** Trust and sign-in state in the private config dir, without paths or account details. */
export function claudeTrustState(cwd: string) {
  const dir = process.env["CLAUDE_CONFIG_DIR"] ?? "";
  const path = join(dir, ".claude.json");
  const config = existsSync(path) ? parseGlobalConfig(readFileSync(path, "utf8"), path) : {};
  const projects: Readonly<Record<string, unknown>> = isRecord(config["projects"])
    ? config["projects"]
    : {};
  const own = projects[realpathSync(cwd)] ?? projects[cwd];
  return {
    projectEntries: Object.keys(projects).length,
    trustAccepted: isRecord(own) && own["hasTrustDialogAccepted"] === true,
    signedIn: config["oauthAccount"] !== undefined,
    credentialsFile: existsSync(join(dir, ".credentials.json")),
  };
}

/**
 * How long a scenario waits after the hook it interrupts on before pressing Escape. After
 * `PreToolUse` the tool is already underway. After `PermissionRequest` Claude has yet to draw its
 * prompt and Elwood to report the session blocked, so Escape waits a second longer to land on it.
 */
const escapeAfterMs = { PreToolUse: 2_000, PermissionRequest: 3_000 } as const;

/** Sends `prompt`, waits for the hook that shows it is underway, then presses Escape. */
async function interrupted(
  context: ClaudeScenarioContext,
  prompt: string,
  signal: keyof typeof escapeAfterMs,
) {
  await context.session.waitForStatus((status) => status === "ready", 60_000);
  await sendPrompt(context, prompt);
  await awaitSignal(context.recording, named("hook", signal), 90_000);
  await settle(escapeAfterMs[signal]);
  await escapeToTurnEnd(context, turnEnd);
}

/** The model an `assistant` transcript record names. */
function assistantModel(record: unknown): unknown {
  if (!isRecord(record) || record["type"] !== "assistant") return undefined;
  const message = record["message"];
  return isRecord(message) ? message["model"] : undefined;
}

/** Resume the same native session and record its next turn. */
export async function finishClaudeResume(context: ClaudeScenarioContext, marker: string) {
  await context.resume();
  const offset = context.recording.raw().length;
  await claudeTurn(context, recallPrompt);
  if (context.canary) requireMarkerReply(context.recording.raw().slice(offset), marker);
}

export const claudeScenarios: readonly ClaudeScenario[] = [
  { name: "plain-turn", run: (c) => claudeTurn(c, "Reply with exactly OK and nothing else.") },
  {
    name: "tool-call",
    run: (c) =>
      claudeTurn(c, "Use the Bash tool to run `sleep 5`, then reply with exactly DONE.", 120_000),
  },
  {
    name: "esc-interrupt",
    // Claude 2.1.341 refuses a standalone `sleep 30`; a ping runs as long and is not a wait.
    run: (c) =>
      interrupted(
        c,
        "Use the Bash tool to run `ping -c 30 127.0.0.1 > /dev/null`, then reply with exactly DONE.",
        "PreToolUse",
      ),
  },
  {
    name: "ask-user-question",
    run: async (context) => {
      const { session, recording } = context;
      await session.waitForStatus((status) => status === "ready", 60_000);
      await sendPrompt(
        context,
        'Use the AskUserQuestion tool exactly once to ask "Which color?" with the options Amber ' +
          "and Blue. Do nothing before it. After the answer, reply with the chosen color only.",
      );
      await awaitSignal(recording, named("hook", "PreToolUse"), 90_000);
      await settle(3_000);
      recording.step("answer by keys", { optionIndex: 0, keys: "Enter" });
      await session.sendKeys("\r");
      await awaitSignal(recording, named("hook", "PostToolUse"), 30_000);
      await awaitSignal(recording, turnEnd, 60_000);
      await settle();
    },
  },
  {
    name: "permission",
    start: { permissionMode: "default" },
    run: (c) =>
      interrupted(
        c,
        "Use the Bash tool to run `touch survey.txt`, then reply DONE.",
        "PermissionRequest",
      ),
  },
  {
    name: "rejected-turn",
    start: { model: bogusClaudeModel },
    run: (c) => claudeTurn(c, claudeRejectedPaste, 60_000),
  },
  {
    // A turn that ends while its background command still runs: whether Claude starts a turn
    // by itself when the command finishes, and what reports it. Named for its setup, since
    // whether such a turn comes depends on the Code Mode.
    name: "background-command",
    run: async (c) => {
      await claudeTurn(
        c,
        "Use the Bash tool with run_in_background to run `ping -c 12 127.0.0.1 > /dev/null`. " +
          "Reply with exactly STARTED right away, without waiting for it. When it finishes, " +
          "reply with exactly FINISHED.",
        120_000,
      );
      if (!(await until(() => c.recording.count("hook", "Stop") >= 2, 60_000)))
        c.recording.step(timedOutStep, { waitingFor: "hook:second-Stop", ms: 60_000 });
      await settle(5_000);
    },
  },
  {
    name: "model-and-effort",
    start: { model: "haiku", reasoningEffort: "low" },
    run: async (c) => {
      await claudeTurn(c, "Reply with exactly OK and nothing else.");
      c.recording.step("type /model with an argument");
      await c.session.sendKeys("/model sonnet\r");
      await settle(5_000);
      // After a turn Claude asks before switching, with the cursor on its "Yes, switch" choice.
      c.recording.step("accept model switch");
      await c.session.sendKeys("\r");
      await settle(3_000);
      await claudeTurn(c, "Reply with exactly OK again and nothing else.");
      recordModelsUsed(c.recording, assistantModel);
    },
  },
  {
    name: "resume",
    start: { permissionMode: "default", tools: ["Read", "Grep"], disallowedTools: ["Bash"] },
    run: async (c) => {
      const { marker, prompt } = rememberMarker();
      await claudeTurn(c, prompt);
      await finishClaudeResume(c, marker);
    },
  },
  {
    name: "startup-trust",
    // Default permissions: with bypass, Claude asks to accept it after the trust answer too.
    start: { autotrust: false, permissionMode: "default", name: "Elwood Named Probe" },
    run: async (c) => {
      c.recording.step("trust state before", claudeTrustState(c.project.cwd));
      await answerTrust(c);
      await settle(3_000);
      c.recording.step("trust state after", claudeTrustState(c.project.cwd));
      // Claude insets --name into the composer rule once the native trust dialog clears.
      const namedComposer = () =>
        /^[─━]{3,} Elwood Named Probe [─━]\s*$/m.test(c.session.terminal.snapshot().text);
      if (c.canary && !(await until(namedComposer, 10_000)))
        throw new CanaryCheckFailure("decision smoke: named Claude composer");
      // Hooks and any prompt the mode adds mid-turn show only once a turn runs.
      await claudeTurn(c, "Reply with exactly OK and nothing else.");
    },
  },
];

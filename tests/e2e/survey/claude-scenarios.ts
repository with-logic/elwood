/**
 * The Claude scenarios of the signal survey (C-E2E-56, PRD §12). Each drives one kind of turn and
 * waits on the signal it is about with a soft bound (`waits.ts`). The AskUserQuestion scenario
 * also measures answering from the hook payload: it picks the first option with Enter and records
 * whether the tool's result followed.
 */

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { bogusClaudeModel } from "../helpers.ts";
import type { ClaudeScenario, ClaudeScenarioContext } from "./claude-survey.ts";
import { awaitSignal, listedDialogs, settle, until } from "./waits.ts";

const escapeKey = "\u001b";
const turnEnd = /^(Stop|StopFailure)$/;

/** Waits for ready, sends one prompt, and waits for one more Stop or StopFailure. */
async function turn(
  { session, recording }: Pick<ClaudeScenarioContext, "session" | "recording">,
  prompt: string,
  ms = 90_000,
) {
  await session.waitForStatus((status) => status === "ready", 60_000);
  const ends = recording.count("hook", turnEnd);
  recording.step("send prompt");
  await session.sendPrompt(prompt);
  const ended = await until(() => recording.count("hook", turnEnd) > ends, ms);
  if (!ended) recording.step("timed out", { waitingFor: "hook:Stop", ms });
  await settle();
}

/** Trust and sign-in state in the private config dir, without paths or account details. */
function startupState(cwd: string): Record<string, string | number | boolean> {
  const dir = process.env["CLAUDE_CONFIG_DIR"] ?? "";
  const path = join(dir, ".claude.json");
  const config = existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>)
    : {};
  const projects = (config["projects"] ?? {}) as Record<string, Record<string, unknown>>;
  const own = projects[realpathSync(cwd)] ?? projects[cwd];
  return {
    projectEntries: Object.keys(projects).length,
    trustAccepted: own?.["hasTrustDialogAccepted"] === true,
    signedIn: config["oauthAccount"] !== undefined,
    credentialsFile: existsSync(join(dir, ".credentials.json")),
  };
}

async function interruptedTool({ session, recording }: ClaudeScenarioContext) {
  await awaitSignal(recording, "hook", "PreToolUse", 60_000);
  await settle(2_000);
  recording.step("press Escape");
  await session.sendKeys(escapeKey);
  await awaitSignal(recording, "hook", turnEnd, 30_000);
  await settle(5_000);
}

export const claudeScenarios: readonly ClaudeScenario[] = [
  { name: "plain-turn", run: (c) => turn(c, "Reply with exactly OK and nothing else.") },
  {
    name: "tool-call",
    run: (c) =>
      turn(c, "Use the Bash tool to run `sleep 5`, then reply with exactly DONE.", 120_000),
  },
  {
    name: "esc-interrupt",
    run: async (c) => {
      await c.session.waitForStatus((status) => status === "ready", 60_000);
      c.recording.step("send prompt");
      // Claude 2.1.341 refuses a standalone `sleep 30`; a ping runs as long and is not a wait.
      await c.session.sendPrompt(
        "Use the Bash tool to run `ping -c 30 127.0.0.1 > /dev/null`, then reply with exactly DONE.",
      );
      await interruptedTool(c);
    },
  },
  {
    name: "ask-user-question",
    run: async ({ session, recording }) => {
      await session.waitForStatus((status) => status === "ready", 60_000);
      recording.step("send prompt");
      await session.sendPrompt(
        'Use the AskUserQuestion tool exactly once to ask "Which color?" with the options Amber ' +
          "and Blue. Do nothing before it. After the answer, reply with the chosen color only.",
      );
      await awaitSignal(recording, "hook", "PreToolUse", 90_000);
      await settle(3_000);
      recording.step("answer by keys", { optionIndex: 0, keys: "Enter" });
      await session.sendKeys("\r");
      await awaitSignal(recording, "hook", "PostToolUse", 30_000);
      await awaitSignal(recording, "hook", turnEnd, 60_000);
      await settle();
    },
  },
  {
    name: "permission",
    start: { permissionMode: "default" },
    run: async (c) => {
      await c.session.waitForStatus((status) => status === "ready", 60_000);
      c.recording.step("send prompt");
      await c.session.sendPrompt("Use the Bash tool to run `touch survey.txt`, then reply DONE.");
      await awaitSignal(c.recording, "hook", "PermissionRequest", 90_000);
      await settle(3_000);
      c.recording.step("press Escape");
      await c.session.sendKeys(escapeKey);
      await awaitSignal(c.recording, "hook", turnEnd, 30_000);
      await settle(5_000);
    },
  },
  {
    name: "rejected-turn",
    start: { model: bogusClaudeModel },
    run: (c) => turn(c, "Reply with exactly OK.", 60_000),
  },
  {
    // A turn that ends while its command still runs: whether Claude starts the next turn by
    // itself when the command finishes, and what reports it (Coal Harbor bug 16).
    name: "self-started-turn",
    run: async (c) => {
      await turn(
        c,
        "Use the Bash tool with run_in_background to run `ping -c 12 127.0.0.1 > /dev/null`. " +
          "Reply with exactly STARTED right away, without waiting for it. When it finishes, " +
          "reply with exactly FINISHED.",
        120_000,
      );
      if (!(await until(() => c.recording.count("hook", "Stop") >= 2, 60_000)))
        c.recording.step("timed out", { waitingFor: "a second Stop", ms: 60_000 });
      await settle(5_000);
    },
  },
  {
    name: "model-and-effort",
    start: { model: "haiku", reasoningEffort: "low" },
    run: async (c) => {
      await turn(c, "Reply with exactly OK and nothing else.");
      c.recording.step("type /model with an argument");
      await c.session.sendKeys("/model sonnet\r");
      await settle(5_000);
      c.recording.step("press Escape");
      await c.session.sendKeys(escapeKey);
      await settle(2_000);
      await turn(c, "Reply with exactly OK again and nothing else.");
    },
  },
  {
    name: "resume",
    run: async (c) => {
      await turn(c, "Reply with exactly OK and nothing else.");
      const resumed = await c.resume();
      await turn({ ...c, session: resumed }, "Reply with exactly AGAIN and nothing else.");
    },
  },
  {
    name: "startup-trust",
    // Default permissions: with bypass, Claude asks to accept it after the trust answer too.
    start: { autotrust: false, permissionMode: "default" },
    run: async ({ session, recording, project }) => {
      recording.step("state before", startupState(project.cwd));
      await until(() => recording.seen("status", /^(ready|blocked)$/), 30_000);
      const dialogs = await listedDialogs(() => session.listDialogs(), 5_000);
      recording.step("dialogs listed", { count: dialogs.length });
      const trust = dialogs[0];
      if (trust !== undefined) {
        recording.step("answer trust");
        // The trusting choice: Claude lists "No, exit" first.
        const yes = trust.choices.find(({ label }) => /^(yes|trust)/i.test(label));
        await session.answerDialog(trust.id, yes?.id ?? "");
        await until(() => recording.seen("status", "ready"), 30_000);
      }
      await settle(3_000);
      recording.step("state after", startupState(project.cwd));
      // Hooks and any prompt the mode adds mid-turn show only once a turn runs.
      await turn({ session, recording }, "Reply with exactly OK and nothing else.");
    },
  },
];

/**
 * The Codex scenarios of the signal survey (C-E2E-56, PRD §12). Each drives one kind of turn and
 * waits on the signal it is about with a soft bound: a signal that never comes is a finding,
 * recorded as a `timed out` step, not a test failure. The test only fails when a scenario cannot
 * get as far as its prompt.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { bogusCodexModel } from "../helpers.ts";
import type { CodexScenario, CodexScenarioContext } from "./codex-survey.ts";
import { awaitSignal, listedDialogs, settle, until } from "./waits.ts";

const turnEnd = /^event_msg\/(task_complete|turn_aborted)$/;
const escapeKey = "\u001b";
const shiftTab = "\u001b[Z";

/** Waits for ready, sends one prompt, and waits for one more turn-end record than before. */
async function turn(
  { session, recording }: Pick<CodexScenarioContext, "session" | "recording">,
  prompt: string,
  ms = 90_000,
) {
  await session.waitForStatus((status) => status === "ready", 60_000);
  const ends = recording.count("log", turnEnd);
  recording.step("send prompt");
  await session.sendPrompt(prompt);
  if (!(await until(() => recording.count("log", turnEnd) > ends, ms)))
    recording.step("timed out", { waitingFor: "a turn-end record", ms });
  await settle();
}

/** What the Codex home's `config.toml` says about trust for this project, without paths. */
function trustState(home: string, cwd: string): Record<string, string | number | boolean> {
  const path = join(home, "config.toml");
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  const projects = [...text.matchAll(/^\[projects\."([^"]+)"\]\s*\ntrust_level\s*=\s*"(\w+)"/gm)];
  const own = projects.find(([, project]) => resolve(project ?? "") === resolve(cwd));
  return { projectEntries: projects.length, thisProject: own?.[2] ?? "none" };
}

export const codexScenarios: readonly CodexScenario[] = [
  {
    name: "plain-turn",
    run: (context) => turn(context, "Reply with exactly OK and nothing else."),
  },
  {
    name: "tool-call",
    run: (context) =>
      turn(context, "Run the shell command `sleep 5`, then reply with exactly DONE.", 120_000),
  },
  {
    name: "esc-interrupt",
    run: async ({ session, recording }) => {
      await session.waitForStatus((status) => status === "ready", 60_000);
      recording.step("send prompt");
      await session.sendPrompt("Run the shell command `sleep 30`, then reply with exactly DONE.");
      await awaitSignal(recording, "hook", "PreToolUse", 60_000);
      await settle(2_000);
      recording.step("press Escape");
      await session.sendKeys(escapeKey);
      await awaitSignal(recording, "log", turnEnd, 30_000);
      await settle(5_000);
    },
  },
  {
    name: "interrupted-question",
    run: async ({ session, recording }) => {
      await session.waitForStatus((status) => status === "ready", 60_000);
      recording.step("Plan mode");
      await session.sendKeys(shiftTab);
      await settle(2_000);
      recording.step("send prompt");
      await session.sendPrompt(
        'Call the BLOCKING request_user_input tool exactly once: id "color", header "Color", ' +
          'question "Which color?", options Amber and Blue. Do nothing before it.',
      );
      await awaitSignal(recording, "question", "raised", 90_000);
      await settle(2_000);
      recording.step("press Escape");
      await session.sendKeys(escapeKey);
      await awaitSignal(recording, "log", turnEnd, 30_000);
      await settle(5_000);
    },
  },
  {
    name: "approval",
    start: { approvalPolicy: "on-request" },
    run: async ({ session, recording }) => {
      await session.waitForStatus((status) => status === "ready", 60_000);
      recording.step("send prompt");
      await session.sendPrompt(
        "Create a file named survey.txt containing the word hello. Use your shell tool. If the sandbox denies the write, request approval to run the command.",
      );
      await awaitSignal(recording, "status", "blocked", 90_000);
      await settle(3_000);
      recording.step("press Escape");
      await session.sendKeys(escapeKey);
      await awaitSignal(recording, "log", turnEnd, 30_000);
      await settle(5_000);
    },
  },
  {
    name: "rejected-turn",
    start: { model: bogusCodexModel },
    run: (context) => turn(context, "Reply with exactly OK.", 60_000),
  },
  {
    name: "model-and-effort",
    start: { model: "gpt-6-luna", reasoningEffort: "medium" },
    run: async (context) => {
      await turn(context, "Reply with exactly OK and nothing else.");
      // Codex 0.175 takes the effort as a flag; a bare `low` is refused with an error row. Enter
      // goes on its own: sent with the text, Codex reads it as a pasted newline, not a submit.
      context.recording.step("type /model with an argument");
      await context.session.sendKeys("/model gpt-6-luna --reasoning=low");
      await settle(1_000);
      await context.session.sendKeys("\r");
      await settle(5_000);
      await turn(context, "Reply with exactly OK again and nothing else.");
    },
  },
  {
    // Whether an Escape on the idle composer changes what the next prompt does.
    name: "idle-escape",
    run: async (context) => {
      await turn(context, "Reply with exactly OK and nothing else.");
      context.recording.step("press Escape");
      await context.session.sendKeys(escapeKey);
      await settle(2_000);
      await turn(context, "Reply with exactly OK again and nothing else.", 60_000);
    },
  },
  {
    name: "resume",
    run: async (context) => {
      await turn(context, "Reply with exactly OK and nothing else.");
      const resumed = await context.resume();
      await turn({ ...context, session: resumed }, "Reply with exactly AGAIN and nothing else.");
    },
  },
  {
    name: "startup-trust",
    start: { autotrust: false },
    prepare: (project) => {
      execFileSync("git", ["init", "-q"], { cwd: project.cwd });
    },
    run: async ({ session, recording, project, sandbox }) => {
      recording.step("trust state before", trustState(sandbox.home, project.cwd));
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
      recording.step("trust state after", trustState(sandbox.home, project.cwd));
      // Codex's hooks start with the first prompt, so one turn shows what follows a trust answer.
      await turn({ session, recording }, "Reply with exactly OK and nothing else.");
    },
  },
];

/**
 * The Codex scenarios of the signal survey (C-E2E-56, PRD §12). Each drives one kind of turn and
 * waits on the signal it is about with a soft bound: a signal that never comes is a finding,
 * recorded as a `timed out` step, not a test failure. A scenario fails only when its steps cannot
 * be driven at all; the test then also checks that hooks and rollout records were seen and that
 * the recording holds no content (`run.ts`).
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isRecord } from "../../../src/core/predicates.ts";
import { bogusCodexModel } from "../bogus-models.ts";
import type { CodexScenario, CodexScenarioContext } from "./codex-survey.ts";
import {
  readToolMarker,
  recallPrompt,
  rememberMarker,
  requireMarkerReply,
} from "./marker-reply.ts";
import { paddedPrompt } from "./rejected-prompt.ts";
import {
  answerTrust,
  escapeKey,
  escapeToTurnEnd,
  recordModelsUsed,
  sendPrompt,
  type TurnEnd,
  turn,
} from "./steps.ts";
import { awaitSignal, named, settle } from "./waits.ts";

const turnEnd: TurnEnd = {
  source: "log",
  name: /^event_msg\/(task_complete|turn_aborted)$/,
  label: "rollout-turn-end",
};
const shiftTab = "\u001b[Z";

/** One prompted turn, ended by a turn-end rollout record. */
const codexTurn = (context: CodexScenarioContext, prompt: string, ms?: number) =>
  turn(context, turnEnd, prompt, ms);

/** What the Codex home's `config.toml` says about trust for this project, without paths. */
export function codexTrustState(home: string, cwd: string) {
  const path = join(home, "config.toml");
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  const projects = [...text.matchAll(/^\[projects\."([^"]+)"\]\s*\ntrust_level\s*=\s*"(\w+)"/gm)];
  const own = projects.find(([, project]) => resolve(project ?? "") === resolve(cwd));
  return { projectEntries: projects.length, trustLevel: own?.[2] ?? "none" };
}

/** The model a `turn_context` rollout record names. */
function turnContextModel(record: unknown): unknown {
  if (!isRecord(record) || record["type"] !== "turn_context") return undefined;
  const payload = record["payload"];
  return isRecord(payload) ? payload["model"] : undefined;
}

/** Codex asks for Folder access on an untrusted Git workspace. */
export function prepareUntrustedCodex(project: { readonly cwd: string }): void {
  execFileSync("git", ["init", "-q"], { cwd: project.cwd });
}

function requireResumeSettings(
  context: CodexScenarioContext,
  offset: number,
  effort: "medium" | "high",
): void {
  if (!context.canary) return;
  const row = context.recording
    .raw()
    .slice(offset)
    .findLast((entry) => entry.source === "log" && entry.name === "turn_context");
  const payload = isRecord(row?.detail) ? row.detail["payload"] : undefined;
  if (!isRecord(payload) || payload["model"] !== resumeModel || payload["effort"] !== effort)
    throw new Error("Codex did not confirm the thread model and requested effort.");
}

// The private home defaults to gpt-6-luna, so falling back to it on resume is observable.
const resumeModel = "gpt-6-astra";

export const codexScenarios: readonly CodexScenario[] = [
  {
    name: "plain-turn",
    run: (context) => codexTurn(context, "Reply with exactly OK and nothing else."),
  },
  {
    name: "tool-call",
    run: (context) => readToolMarker(context, turnEnd),
  },
  {
    name: "esc-interrupt",
    run: async (context) => {
      const { session, recording } = context;
      await session.waitForStatus((status) => status === "ready", 60_000);
      await sendPrompt(context, "Run the shell command `sleep 30`, then reply with exactly DONE.");
      await awaitSignal(recording, named("hook", "PreToolUse"), 60_000);
      await settle(2_000);
      await escapeToTurnEnd(context, turnEnd);
    },
  },
  {
    name: "interrupted-question",
    run: async (context) => {
      const { session, recording } = context;
      await session.waitForStatus((status) => status === "ready", 60_000);
      recording.step("press Shift+Tab (Plan mode)");
      await session.sendKeys(shiftTab);
      await settle(2_000);
      await sendPrompt(
        context,
        'Call the BLOCKING request_user_input tool exactly once: id "color", header "Color", ' +
          'question "Which color?", options Amber and Blue. Do nothing before it.',
      );
      await awaitSignal(recording, named("question", "raised"), 90_000);
      await settle(2_000);
      await escapeToTurnEnd(context, turnEnd);
    },
  },
  {
    name: "approval",
    start: { approvalPolicy: "on-request" },
    run: async (context) => {
      const { session, recording } = context;
      await session.waitForStatus((status) => status === "ready", 60_000);
      await sendPrompt(
        context,
        "Create a file named survey.txt containing the word hello. Use your shell tool. If the sandbox denies the write, request approval to run the command.",
      );
      await awaitSignal(recording, named("status", "blocked"), 90_000);
      await settle(3_000);
      await escapeToTurnEnd(context, turnEnd);
    },
  },
  {
    name: "rejected-turn",
    start: { model: bogusCodexModel },
    run: (context) => codexTurn(context, paddedPrompt, 60_000),
  },
  {
    name: "model-and-effort",
    start: { model: "gpt-6-luna", reasoningEffort: "medium" },
    run: async (context) => {
      await codexTurn(context, "Reply with exactly OK and nothing else.");
      // A different model and effort, so the records show a real switch. Codex 0.175 takes the
      // effort as a flag; a bare `low` is refused with an error row. Enter goes on its own: sent
      // with the text, Codex reads it as a pasted newline, not a submit.
      context.recording.step("type /model with an argument");
      await context.session.sendKeys("/model gpt-6-astra --reasoning=low");
      await settle(1_000);
      await context.session.sendKeys("\r");
      await settle(5_000);
      await codexTurn(context, "Reply with exactly OK again and nothing else.");
      recordModelsUsed(context.recording, turnContextModel);
    },
  },
  {
    // Whether an Escape on the idle composer changes what the next prompt does.
    name: "idle-escape",
    run: async (context) => {
      await codexTurn(context, "Reply with exactly OK and nothing else.");
      context.recording.step("press Escape");
      await context.session.sendKeys(escapeKey);
      await settle(2_000);
      await codexTurn(context, "Reply with exactly OK again and nothing else.", 60_000);
    },
  },
  {
    name: "resume",
    start: { model: resumeModel, reasoningEffort: "medium" },
    run: async (context) => {
      const { marker, prompt } = rememberMarker();
      await codexTurn(context, prompt);
      requireResumeSettings(context, 0, "medium");
      await context.resume("high");
      // Give the restored screen time to replay before another prompt can account for a turn.
      await context.session.waitForStatus((status) => status === "ready", 60_000);
      await settle(2_000);
      const offset = context.recording.raw().length;
      await codexTurn(context, recallPrompt);
      if (context.canary) requireMarkerReply(context.recording.raw().slice(offset), marker);
      requireResumeSettings(context, offset, "high");
    },
  },
  {
    name: "startup-trust",
    start: { autotrust: false },
    prepare: prepareUntrustedCodex,
    run: async (context) => {
      const { recording, project, sandbox } = context;
      recording.step("trust state before", codexTrustState(sandbox.home, project.cwd));
      await answerTrust(context);
      await settle(3_000);
      recording.step("trust state after", codexTrustState(sandbox.home, project.cwd));
      // Codex's hooks start with the first prompt, so one turn shows what follows a trust answer.
      await codexTurn(context, "Reply with exactly OK and nothing else.");
    },
  },
];

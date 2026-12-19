/** Recorded Claude question screen and terminal turn hooks (PRD §5.10, C-QUESTION-03). */
import { readFileSync } from "node:fs";
import { isRecord } from "../../src/core/predicates.ts";
import type { ClaudeHookEventFor, ClaudeHookHandlers } from "../../src/index.ts";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { fixture } from "../unit/questions/helpers.ts";
import { composer, singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { questionSession } from "./question-session-helpers.ts";

type Ending = "Stop" | "StopFailure";

function recordedEnding(name: Ending, scenario: string) {
  const file = new URL(
    `../fixtures/claude-2.1.341/signals/${scenario}.code-mode-off.jsonl`,
    import.meta.url,
  );
  for (const line of readFileSync(file, "utf8").trimEnd().split("\n")) {
    const entry: unknown = JSON.parse(line);
    if (
      isRecord(entry) &&
      entry["source"] === "hook" &&
      entry["name"] === name &&
      isRecord(entry["detail"])
    )
      return entry["detail"];
  }
  throw new Error(`Missing recorded ${name} hook`);
}

const endings = {
  Stop: recordedEnding("Stop", "ask-user-question"),
  StopFailure: recordedEnding("StopFailure", "rejected-turn"),
};

export async function questionTurnSession(hooks?: ClaudeHookHandlers) {
  const h = await questionSession(singleQuestionToolInput, hooks);
  const ask = async (toolUseId: string, promptId?: string) => {
    await h.hook("PermissionRequest", { tool_use_id: toolUseId, prompt_id: promptId });
    await h.show(fixture("freeform-questions"));
    const requests = await h.session.listQuestions();
    if (requests.length !== 1) throw new Error("Expected one visible recorded question");
    return requests[0]!;
  };
  const end = (ending: Ending, promptId?: string, extra?: Record<string, unknown>) =>
    h.hook(ending, { ...endings[ending], session_id: "native", prompt_id: promptId, ...extra });
  const idle = async () => {
    h.pty.emitData(`\x1b[2J\x1b[H${claudeTty(composer().text)}`);
    await h.session.terminal.settled();
  };
  return { ...h, ask, end, idle };
}

/** Require both the original text and the native ID in a simulated Claude submit. */
export function promptFields(prompt_id: string, prompt: string) {
  return { prompt_id, prompt } satisfies Pick<ClaudeHookEventFor<"UserPromptSubmit">, "prompt"> & {
    prompt_id: string;
  };
}

/** The native prompt has been confirmed and its composer repainted. */
export async function runningTurn(promptId: string) {
  const h = await questionTurnSession();
  await h.idle();
  await h.session.sendMessage("first");
  await h.hook("UserPromptSubmit", promptFields(promptId, "first"));
  await h.idle();
  return h;
}

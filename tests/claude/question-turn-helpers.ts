/** Recorded Claude question screen and terminal turn hooks (PRD §5.10, C-QUESTION-03). */
import { readFileSync } from "node:fs";
import { isRecord } from "../../src/core/predicates.ts";
import type { ClaudeHookHandlers } from "../../src/index.ts";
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

export const directAnswer = {
  permissionDecision: "allow",
  updatedInput: { answers: { "Which test note?": "Brief (short)" } },
} as const;

export async function pendingPreToolSession(
  decision: typeof directAnswer | { readonly permissionDecision: "deny" },
) {
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const h = await questionTurnSession({
    PreToolUse: {
      AskUserQuestion: async () => {
        entered.resolve();
        await finish.promise;
        return decision;
      },
    },
  });
  await h.idle();
  await h.session.waitForStatus((status) => status === "ready");
  return { ...h, entered: entered.promise, finish: finish.resolve };
}

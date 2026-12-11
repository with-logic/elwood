/** Native compact-question setup shared by the status and observer tests. */
import type { ClaudeHookHandlers } from "../../src/index.ts";
import { compactFrame, compactQuestions } from "../unit/questions/compact-fixture.ts";
import { questionSession } from "./question-session-helpers.ts";

export const prompt_id = "turn-1";
export const tool_use_id = "question-1";

export async function setup(hooks?: ClaudeHookHandlers) {
  const h = await questionSession({ questions: compactQuestions }, hooks);
  await h.hook("UserPromptSubmit", { prompt_id, prompt: "Ask a question" });
  return h;
}

export async function showQuestion(h: Awaited<ReturnType<typeof setup>>, id = tool_use_id) {
  await h.hook("PermissionRequest", { prompt_id, tool_use_id: id });
  await h.show(compactFrame);
}

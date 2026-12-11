/** Correlate the one public close to the native question across trailing Stop hooks (C-QUESTION-03). */
import { readFileSync } from "node:fs";
import { afterEach, expect, test } from "vitest";
import { isQuestions } from "../../src/claude/validate/tool-values.ts";
import { isRecord } from "../../src/core/predicates.ts";
import type { ElwoodQuestionEvent } from "../../src/index.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession, user } from "./session-user-activity-helpers.ts";

afterEach(resetFakes);
const fixture: unknown = JSON.parse(
  readFileSync(
    new URL("../fixtures/claude-2.1.305/questions/freeform-hooks.json", import.meta.url),
    "utf8",
  ),
);

function isRecordedQuestionHook(hook: unknown): hook is Readonly<Record<string, unknown>> {
  return (
    isRecord(hook) &&
    hook["tool_name"] === "AskUserQuestion" &&
    isRecord(hook["tool_input"]) &&
    isQuestions(hook["tool_input"]["questions"])
  );
}
if (
  !Array.isArray(fixture) ||
  fixture.length !== 2 ||
  !fixture.every(isRecordedQuestionHook) ||
  fixture[0]?.["hook_event_name"] !== "PreToolUse" ||
  fixture[1]?.["hook_event_name"] !== "PostToolUse"
)
  throw new Error("Expected recorded PreToolUse and PostToolUse question hooks");
const hooks = fixture;

test.each([
  "answered",
  "cancelled",
] as const)("C-QUESTION-03 Claude emits one %s close for the original raised request", async (reason) => {
  const h = await startPromptActivitySession();
  const recorded: ElwoodQuestionEvent[] = [];
  h.session.on("question", (event) => recorded.push(event));
  try {
    const toolUseId = "native-question";
    await h.hook({ ...hooks[0], tool_use_id: toolUseId, prompt_id: "turn" });
    await h.hook({
      hook_event_name: "PermissionRequest",
      tool_name: "AskUserQuestion",
      tool_input: singleQuestionToolInput,
      prompt_id: "turn",
    });
    const [request] = await h.session.listQuestions();
    expect(request).toBeDefined();
    if (reason === "answered")
      await h.hook({ ...hooks[1], tool_use_id: toolUseId, prompt_id: "turn" });
    else {
      h.append(
        user("turn", [
          { type: "tool_result", tool_use_id: toolUseId, is_error: true, content: "rejected" },
        ]),
      );
    }
    // Stop scans the completed transcript before retiring any remaining tool calls.
    const stop = { hook_event_name: "Stop", prompt_id: "turn", stop_hook_active: false };
    await h.hook(stop);
    expect(await h.session.listQuestions()).toEqual([]);
    await h.hook(stop);
    expect(recorded).toEqual([
      expect.objectContaining({ phase: "raised", request }),
      expect.objectContaining({ phase: "closed", request, reason }),
    ]);
  } finally {
    await h.session.kill();
  }
});

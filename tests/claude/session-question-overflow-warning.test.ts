/** A Claude question budget episode reports one public diagnostic (PRD §5.10). */
import { afterEach, expect, test } from "vitest";
import { questionHookByteLimit } from "../../src/claude/questions/hook-budget.ts";
import type { ElwoodActivityEvent, ElwoodWarningEvent } from "../../src/index.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(disposeQuestionSessions);

test("C-QUESTION-01 repeated oversized hooks emit one content-free warning per episode", async () => {
  const { session, hook } = await questionSession(singleQuestionToolInput);
  const warnings: ElwoodWarningEvent[] = [];
  const activities: ElwoodActivityEvent[] = [];
  session.on("warning", (event) => {
    if (event.code === "question_automation_disabled") warnings.push(event);
  });
  session.on("activity", (event) => {
    if (event.kind === "warning") activities.push(event);
  });
  const input = {
    tool_use_id: "PRIVATE_TOOL_ID",
    tool_input: {
      questions: [
        {
          ...singleQuestionToolInput.questions[0],
          question: "PRIVATE_PROMPT",
          options: [{ label: "private", description: "x".repeat(questionHookByteLimit / 2) }],
        },
      ],
    },
  };
  for (const count of [1, 2]) {
    await hook("PreToolUse", input);
    await hook("PreToolUse", input);
    expect(warnings).toHaveLength(count);
    const warning = warnings[count - 1];
    expect(warning).toMatchObject({ agent: "claude", source: "lifecycle", raw: "" });
    expect(
      activities.filter((event) => event.label === "question_automation_disabled"),
    ).toHaveLength(count);
    expect(activities).toContainEqual(expect.objectContaining({ raw: warning }));
    expect(JSON.stringify([warnings, activities])).not.toContain("PRIVATE_");
    await hook("Stop", { stop_hook_active: false });
  }
});

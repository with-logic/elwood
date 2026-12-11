/** A late Stop cannot retire a question opened by the raw successor of a reused ID. */
import { afterEach, expect, test, vi } from "vitest";
import { fixture } from "../unit/questions/helpers.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

test("C-QUESTION-03 a Stop arriving after the reused-ID successor PreToolUse leaves its question pending", async () => {
  const h = await questionSession(singleQuestionToolInput);
  const prompt_id = "reused";
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const first = h.session.sendMessage("first");
  await vi.advanceTimersByTimeAsync(200);
  await first;
  await h.hook("UserPromptSubmit", { prompt_id, prompt: "first" });
  await h.session.sendKeys("raw successor\r");
  await h.hook("UserPromptSubmit", { prompt_id, prompt: "raw successor" });
  const fields = { prompt_id, tool_use_id: "successor-tool" };
  await h.hook("PreToolUse", fields);
  await h.hook("Stop", { prompt_id, stop_hook_active: false });
  expect(h.session.status).toBe("running");

  await h.hook("PermissionRequest", fields);
  const painted = h.show(fixture("freeform-questions"));
  await vi.advanceTimersByTimeAsync(25);
  await painted;
  expect(await h.session.listQuestions()).toHaveLength(1);
  expect(h.pty.writes).toEqual(["\x1b[200~first\x1b[201~", "\r", "raw successor\r"]);
});

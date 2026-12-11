/** Ambiguous Claude endings cannot retire a question from a same-ID native successor. */
import { afterEach, expect, test, vi } from "vitest";
import { captureLiveStopInput } from "../../src/core/stop-input.ts";
import { fixture } from "../unit/questions/helpers.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test.each([
  "Stop",
  "StopFailure",
] as const)("C-QUESTION-03 late %s after a reused-ID successor PreToolUse leaves its question pending", async (hook_event_name) => {
  const h = await startPromptActivitySession();
  try {
    const prompt_id = "reused";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const first = h.session.sendMessage("first");
    await vi.advanceTimersByTimeAsync(200);
    await first;
    await h.submit("first", prompt_id);

    await h.session.sendKeys("raw successor\r");
    await h.submit("raw successor", prompt_id);
    const fields = {
      prompt_id,
      tool_use_id: "successor-tool",
      tool_name: "AskUserQuestion",
      tool_input: singleQuestionToolInput,
    };
    await h.hook({ hook_event_name: "PreToolUse", ...fields });
    const decisions = h.session.statusDecisions().length;
    const hookOwnership = vi.fn();
    h.session.on("hook:Stop", () => {
      hookOwnership(captureLiveStopInput(h.session)?.());
      return undefined;
    });
    await h.hook({ hook_event_name, prompt_id, error: "model_not_found" });
    expect(h.session.status).toBe("running");
    expect(h.session.statusDecisions()).toHaveLength(decisions);
    if (hook_event_name === "Stop") expect(hookOwnership).toHaveBeenCalledExactlyOnceWith(false);

    await h.hook({ hook_event_name: "PermissionRequest", ...fields });
    const frame = fixture("freeform-questions");
    h.pty.emitData(`\x1b[H\x1b[2J${frame.lines.join("\r\n")}\x1b[${frame.cursorRow + 1};1H`);
    await vi.advanceTimersByTimeAsync(25);
    await h.session.terminal.settled();
    expect(await h.session.listQuestions()).toHaveLength(1);
    expect(h.pty.writes).toEqual(["\x1b[200~first\x1b[201~", "\r", "raw successor\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

/** Report failed native-question reads without losing terminal output or leaking screen text (C-API-72). */
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeQuestionAdapter } from "../../src/claude/questions/index.ts";
import type { ElwoodWarningEvent } from "../../src/index.ts";
import { fixture } from "../unit/questions/helpers.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(disposeQuestionSessions);
test("C-API-72 failed question frame reads report the session's frame warning once", async () => {
  const { session, pty, hook } = await questionSession(singleQuestionToolInput);
  await hook("PreToolUse");
  const warnings: ElwoodWarningEvent[] = [];
  session.on("warning", (warning) => warnings.push(warning));
  const data: string[] = [];
  session.on("terminal:data", ({ data: chunk }) => data.push(chunk));
  const render = vi.spyOn(ClaudeQuestionAdapter.prototype, "render").mockImplementation(() => {
    throw new Error("private frame detail");
  });
  try {
    for (const name of ["freeform-questions", "questions"]) {
      render.mockClear();
      const paint = `\x1b[H\x1b[2J${fixture(name).lines.join("\r\n")}`;
      pty.emitData(paint);
      await session.terminal.settled();
      expect(render).toHaveBeenCalled();
      expect(data.at(-1)).toBe(paint);
    }
    expect(warnings).toMatchObject([
      { code: "frame_observer_failed", raw: "frame_observer_failed" },
    ]);
  } finally {
    render.mockRestore();
  }
});

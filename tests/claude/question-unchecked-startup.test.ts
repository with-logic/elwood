/** A bounded unchecked prompt holds for a native Claude question during startup (C-API-80). */
import { afterEach, expect, test, vi } from "vitest";
import { startClaude } from "../../src/index.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { fixture } from "../unit/questions/helpers.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});
test("C-API-80 an unchecked prompt waits for the native question to close", async () => {
  installFakes();
  const cwd = tempDir();
  const session = await startClaude({ cwd, initialSize: { cols: 200, rows: 45 } });
  const pty = ptys[0]!;
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const hook = (hook_event_name: "PreToolUse" | "PostToolUse", extra = {}) =>
      pty.dispatchHook(session.elwoodSessionId, {
        cwd,
        session_id: "native",
        tool_name: "AskUserQuestion",
        tool_use_id: "question",
        tool_input: singleQuestionToolInput,
        hook_event_name,
        ...extra,
      });
    await hook("PreToolUse");
    const frame = fixture("freeform-questions");
    pty.emitData(
      `\x1b[H\x1b[2J${frame.lines.join("\r\n")}\x1b[${frame.cursorRow + 1};${frame.cursorX + 1}H`,
    );
    await vi.advanceTimersByTimeAsync(300);
    expect(await session.listQuestions()).toHaveLength(1);
    const sent = session.sendPrompt("after the question", {
      inputTarget: "unchecked",
      startupWaitMs: 100,
    });
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);
    const answers = { "Which test note?": "Brief (short)" };
    await hook("PostToolUse", {
      tool_input: { ...singleQuestionToolInput, answers },
      tool_response: { answers },
    });
    pty.emitData(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await session.listQuestions()).toEqual([]);
    expect(pty.writes).toEqual(["\x1b[200~after the question\x1b[201~", "\r"]);
    await sent;
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

/** C-E2E-15. A native custom tool call, result and final reply through public stream. */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { isRecord } from "../../src/core/predicates.ts";
import { CodexSession, type TurnEvent } from "../../src/index.ts";
import { initialDeadlineMs } from "../../src/runtime/readiness/initial-ready.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { surveyTurn } from "../helpers/survey-turn.ts";
import { installFakes, ptys, resetFakes, rolloutHeader, tempDir } from "./helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test("C-E2E-15 Codex stream yields the recorded tool pair and final reply, then closes", async () => {
  const row = surveyTurn("codex-0.175.0/signals/tool-call");
  installFakes({ version: "0.175.0" });
  const cwd = tempDir();
  const path = join(cwd, "rollout.jsonl");
  writeFileSync(path, rolloutHeader(String(row("hook", "SessionStart")["session_id"])), {
    mode: 0o600,
  });
  const owner = new CodexSession({ cwd, autotrust: true });
  const prompt = "Read MARKER.txt and reply with its contents.";
  const marker = "elwood-marker";
  try {
    const session = await owner.start();
    const pty = ptys[0]!;
    const hook = async (name: string, extra = {}) => {
      const result = await pty.dispatchHook(session.elwoodSessionId, {
        ...row("hook", name),
        cwd,
        transcript_path: path,
        ...extra,
      });
      expect(result.exitCode).toBe(0);
    };
    vi.useFakeTimers();
    const events: TurnEvent[] = [];
    const ended = (async () => {
      for await (const event of owner.stream(prompt)) events.push(event);
    })();
    void ended.catch(() => undefined);
    // The recording reaches ready before its prompt. Its first SessionStart arrives after Enter.
    pty.emitData("\x1b[2J\x1b[H");
    await vi.advanceTimersByTimeAsync(initialDeadlineMs + 500); // Still below the 60-second backstop.
    expect(pty.writes).toEqual([]);
    pty.emitData(emptyComposer("codex"));
    await vi.waitFor(() => expect(pty.writes).toContain("\r"));
    expect(pty.writes.at(-2)).toBe(`\x1b[200~${prompt}\x1b[201~`);
    appendFileSync(path, `${JSON.stringify(row("log", "event_msg/task_started"))}\n`);
    await hook("SessionStart");
    await hook("UserPromptSubmit", { prompt });
    // The scrubber preserves native payloads but anonymizes call_id as a key and content as lengths.
    let toolCallId: string | undefined;
    const record = (name: string, fields: Record<string, unknown>, index = 0) => {
      const raw = row("log", `response_item/${name}`, index);
      const payload = raw["payload"];
      if (!isRecord(payload)) throw new Error("Missing Codex response_item payload");
      const { "id#16": callId, ...rest } = payload;
      if (name === "custom_tool_call") {
        if (typeof callId !== "string") throw new Error("Expected a recorded native call_id");
        toolCallId = callId;
      }
      if (name === "custom_tool_call_output") expect(callId).toBe(toolCallId);
      appendFileSync(
        path,
        `${JSON.stringify({
          ...raw,
          payload: { ...rest, ...(typeof callId === "string" && { call_id: callId }), ...fields },
        })}\n`,
      );
    };
    record("custom_tool_call", { input: 'text(await tools.exec_command({cmd:"cat MARKER.txt"}))' });
    record("custom_tool_call_output", { output: [{ type: "input_text", text: marker }] });
    const final = row("log", "response_item/message", -1)["payload"];
    if (!isRecord(final) || final["phase"] !== "final_answer")
      throw new Error("Expected final_answer");
    record("message", { content: [{ type: "output_text", text: marker }] }, -1);
    await hook("Stop", { last_assistant_message: marker });
    appendFileSync(path, `${JSON.stringify(row("log", "event_msg/task_complete"))}\n`);
    pty.emitData(emptyComposer("codex"));
    await vi.advanceTimersByTimeAsync(3_000);
    await ended;
    expect(events.map((event) => event.type)).toEqual(["tool_call", "tool_result", "text"]);
    expect(events[0]).toMatchObject({ name: "exec", input: expect.stringContaining("MARKER.txt") });
    expect(events[1]).toMatchObject({ output: marker });
    expect(events[2]).toMatchObject({ text: marker });
  } finally {
    vi.useRealTimers();
    await owner.close();
  }
});

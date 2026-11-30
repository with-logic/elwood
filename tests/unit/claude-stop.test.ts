/** A missing Claude Stop diagnoses the timed-out e2e turn before its cleanup (PRD §12). */
import { expect, test } from "vitest";
import type { ClaudeEventMap, ElwoodSessionStatus } from "../../src/core/types.ts";
import { TypedEmitter } from "../../src/events/emitter.ts";
import { observeClaudeStops } from "../e2e/claude-stop.ts";

const commonHook = { cwd: "/project", session_id: "native-session" };
const message = "Get this reply.";

function setup() {
  const emitter = new TypedEmitter<ClaudeEventMap>();
  const diagnostics: string[] = [];
  const context = {
    after: () => {},
    diagnostic: (message: string) => void diagnostics.push(message),
  };
  let status: ElwoodSessionStatus = "running";
  const setStatus = (next: ElwoodSessionStatus) => {
    status = next;
    emitter.emit("status", { elwoodSessionId: "session", status });
  };
  const turns = observeClaudeStops(context, {
    get status() {
      return status;
    },
    terminal: { snapshot: () => ({ text: "Claude's current screen" }) },
    on: emitter.on.bind(emitter),
    sendMessage: () => Promise.resolve(),
  });
  emitter.emit("hook", { ...commonHook, hook_event_name: "SessionStart", source: "startup" });
  setStatus("ready");
  turns.markTestReadyToSend();
  const turn = turns.sendMessage(message);
  setStatus("running");
  return { diagnostics, emitter, turn, hooks: turns.hooks };
}

test.each([
  { prompt: message, expected: true },
  { prompt: "An unrelated send.", expected: false },
])("a Stop timeout preserves the timeline, screen, and matching submit ($expected)", async ({
  prompt,
  expected,
}) => {
  const { diagnostics, emitter, turn } = setup();
  await turn.sent;
  emitter.emit("hook", { ...commonHook, hook_event_name: "UserPromptSubmit", prompt });

  await expect(turn.waitForStop("turn Stop", { timeoutMs: 1 })).rejects.toThrow(
    "Timed out waiting for turn Stop",
  );
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]).toContain(`status=running; UserPromptSubmit for this send=${expected}`);
  expect(diagnostics[0]).toMatch(
    /SessionStart@\d+ status:ready@\d+ test-ready-to-send@\d+ .*sent@\d+ UserPromptSubmit@\d+/u,
  );
  expect(diagnostics[0]).toContain("Claude's current screen");
});

test("a received Stop completes without a timeout diagnostic", async () => {
  const { diagnostics, emitter, turn } = setup();
  await turn.sent;
  const stop = { ...commonHook, hook_event_name: "Stop", stop_hook_active: false } as const;
  emitter.emit("hook", stop);
  await expect(turn.waitForStop("turn Stop")).resolves.toEqual(stop);
  expect(diagnostics).toEqual([]);
});

test("the Stop wait ignores earlier hooks and includes the first eligible index", async () => {
  const { diagnostics, emitter, hooks, turn } = setup();
  await turn.sent;
  const earlier = {
    ...commonHook,
    hook_event_name: "Stop",
    stop_hook_active: false,
    last_assistant_message: "Previous turn",
  } as const;
  emitter.emit("hook", earlier);
  const startHookIndex = hooks.length;
  const later = { ...earlier, last_assistant_message: "Current turn" };
  emitter.emit("hook", later);

  await expect(
    turn.waitForStop("turn Stop", { startHookIndex, timeoutMs: 1_000 }),
  ).resolves.toEqual(later);
  expect(diagnostics).toEqual([]);
});

/** Hook bookkeeping continues after notification failures (PRD §6.4, C-HOOK-22). */
import { expect, test, vi } from "vitest";
import {
  buildClaudeHookErrorHandler,
  buildClaudeHookHandler,
} from "../../src/claude/session/hook-handler.ts";
import { assertStopInput } from "../../src/core/stop-input.ts";
import { TurnStateWatcher } from "../../src/core/turn-state.ts";
import type { ClaudeEventMap } from "../../src/core/types.ts";
import { TypedEmitter } from "../../src/events/emitter.ts";
import { initialReady } from "../../src/runtime/readiness/initial-ready.ts";
import { createSessionRecord } from "../../src/state/store.ts";

test.each([
  "transcript_observation",
  "transcript_scan",
  "readiness",
] as const)("C-HOOK-22 %s failure cannot abort the captured response or later bookkeeping", async (failure) => {
  const emitter = new TypedEmitter<ClaudeEventMap>();
  if (failure === "transcript_observation")
    emitter.on("hook:Stop", () => ({ decision: "block", reason: "retained decision" }));
  // InstructionsLoaded accepts no response; Stop scans only without a block.
  // These continuation paths can therefore preserve only a no-decision reply.
  const hookError = vi.fn();
  emitter.on("hookError", hookError);
  const warnings: unknown[] = [];
  emitter.on("warning", (event) => warnings.push(event));
  const turn = new TurnStateWatcher();
  const arm = vi.spyOn(turn, "arm");
  const scan = vi.fn(() => {
    if (failure === "transcript_scan") throw new Error("private transcript");
  });
  const ready = initialReady(() => {
    throw new Error("private lifecycle");
  });
  const handler = buildClaudeHookHandler({
    record: createSessionRecord({ id: "session", cwd: "/tmp" }),
    options: { cwd: "/tmp" },
    emitter,
    ready,
    sessionStarted: () => {},
    transcriptWatcher: {
      scan,
      observeUserPromptHook: ({ hasText }) => hasText,
      deferTaskPrompt: () => undefined,
    },
    getSession: () => undefined,
    getTurnWatcher: () => turn,
    observeHookTranscript: () => {
      if (failure === "transcript_observation") throw new Error("private transcript");
    },
  });
  const result = await handler({
    hook_event_name: failure === "readiness" ? "InstructionsLoaded" : "Stop",
    session_id: "claude-1",
    cwd: "/tmp",
    file_path: "/tmp/CLAUDE.md",
    memory_type: "Project",
  });
  expect(result).toEqual({
    exitCode: 0,
    stdout:
      failure === "transcript_observation"
        ? '{"decision":"block","reason":"retained decision"}\n'
        : "",
    stderr: "",
  });
  if (failure === "transcript_scan") {
    expect(scan).toHaveBeenCalledOnce();
    expect(arm).toHaveBeenCalledOnce();
  } else {
    expect(scan).not.toHaveBeenCalled();
    expect(arm).not.toHaveBeenCalled();
  }
  expect(hookError).not.toHaveBeenCalled();
  expect(warnings).toEqual([
    expect.objectContaining({
      code: "hook_observer_failed",
      phase: failure === "readiness" ? "lifecycle" : "transcript",
    }),
  ]);
  expect(JSON.stringify(warnings)).not.toContain("private");
});

test("C-HOOK-04 malformed Stop arriving before the live instance uses the startup record", async () => {
  const record = createSessionRecord({ id: "starting", cwd: "/tmp" });
  const emitter = new TypedEmitter<ClaudeEventMap>();
  let late: Promise<void> | undefined;
  emitter.on("hookError", () => {
    assertStopInput(record);
    late = Promise.resolve().then(() => {
      expect(() => assertStopInput(record)).toThrow("already completed");
      assertStopInput({ elwoodSessionId: record.elwoodSessionId });
    });
  });
  const onError = buildClaudeHookErrorHandler(record, emitter, () => undefined);
  onError({ hookEventName: "Stop", category: "invalid_input", message: "Invalid hook input" });
  expect(late).toBeDefined();
  await late;
});

test("C-API-65 a StopFailure arriving before session construction still publishes the failure", async () => {
  const emitter = new TypedEmitter<ClaudeEventMap>();
  const activities = vi.fn();
  const status = vi.fn();
  const backlog = vi.fn(() => false);
  emitter.on("activity", activities);
  emitter.on("status", status);
  const handler = buildClaudeHookHandler({
    record: createSessionRecord({ id: "early", cwd: "/tmp" }),
    options: { cwd: "/tmp" },
    emitter,
    ready: initialReady(() => {}),
    sessionStarted: () => {},
    transcriptWatcher: {
      scan: (onBacklog) => onBacklog?.(backlog),
      observeUserPromptHook: ({ hasText }) => hasText,
      deferTaskPrompt: () => undefined,
    },
    getSession: () => undefined,
    getTurnWatcher: () => new TurnStateWatcher(),
    observeHookTranscript: () => {},
  });
  const result = await handler({
    hook_event_name: "StopFailure",
    session_id: "early",
    cwd: "/tmp",
    prompt_id: "rejected",
    error: "model_not_found",
  });
  expect(result.exitCode).toBe(0);
  expect(activities).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "turn_failure", turnId: "rejected" }),
  );
  expect(status).not.toHaveBeenCalled();
  expect(backlog).not.toHaveBeenCalled();
});

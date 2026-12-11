/** Claude hooks received during bridge startup still publish and reply (PRD §§5.4, 6.2). */
import { afterEach, expect, test, vi } from "vitest";
import type { BridgeProcessResult } from "../../src/bridge/types.ts";
import { setHookBridgeFactoryForTests } from "../../src/claude/session/index.ts";
import { TypedEmitter } from "../../src/events/emitter.ts";
import { startClaude } from "../../src/index.ts";
import { nativeQuestions } from "../unit/questions/lifecycle-helpers.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
  resetFakes();
});

test("a bridge-startup question hook publishes activity and returns the caller decision", async () => {
  installFakes();
  const cwd = tempDir();
  const event = {
    hook_event_name: "PermissionRequest",
    session_id: "native",
    cwd,
    tool_name: "AskUserQuestion",
    tool_input: { questions: nativeQuestions },
  };
  const caller = vi.fn((_event: unknown) => ({ behavior: "deny", message: "declined" }) as const);
  const emit = vi.spyOn(TypedEmitter.prototype, "emit");
  let reply: BridgeProcessResult | undefined;
  setHookBridgeFactoryForTests((_path, _token, _sessionId, dispatch) => ({
    start: async () => {
      expect(ptys).toHaveLength(0);
      reply = await dispatch(event);
    },
    stop: async () => {},
  }));

  const session = await startClaude({
    cwd,
    hooks: { PermissionRequest: { AskUserQuestion: caller } },
  });
  try {
    expect(caller).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(event));
    const observed = caller.mock.lastCall?.[0];
    expect(emit.mock.calls).toContainEqual(["hook", observed]);
    expect(emit.mock.calls).toContainEqual([
      "activity",
      expect.objectContaining({ kind: "hook", hookEventName: "PermissionRequest", raw: observed }),
    ]);
    expect(reply).toEqual({ exitCode: 0, stderr: "", stdout: expect.any(String) });
    expect(JSON.parse(reply!.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "deny", message: "declined" },
      },
    });
  } finally {
    await session.kill();
  }
});

/** File permission inputs and native hook correlation on the fake PTY (C-ATTN-01/02). */
import { afterEach, expect, test, vi } from "vitest";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { resetFakes } from "./helpers.ts";
import { replay } from "./permission-replay.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test.each([
  { tool_name: "Write", tool_input: { file_path: "proof.txt", content: "hello" } },
  {
    tool_name: "Edit",
    tool_input: {
      file_path: "proof.txt",
      old_string: "hi",
      new_string: "hello",
      replace_all: false,
    },
  },
])("C-ATTN-01 $tool_name holds queue-backed input before its id-less permission hook", async (tool) => {
  const h = await replay("off", undefined, tool);
  try {
    const queued = h.session.sendMessage("after file approval");
    void queued.catch(() => {});
    const before = [...h.pty.writes];
    await h.draw(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(500);
    expect(h.pty.writes).toEqual(before);
    const ids: (string | undefined)[] = [];
    h.session.on("activity", (e) => {
      if (e.kind === "hook" && e.hookEventName === "PermissionRequest") {
        ids.push(e.toolUseId);
        expect(e.raw).not.toHaveProperty("tool_use_id");
      }
    });
    expect((await h.request()).exitCode).toBe(0);
    expect(ids).toEqual([h.pre["tool_use_id"]]);
    expect(h.session.status).toBe("blocked");
    const post = { ...h.pre, hook_event_name: "PostToolUse", tool_response: "done" };
    await h.dispatch({ ...post, tool_use_id: "other" });
    expect(h.session.status).toBe("blocked");
    await h.dispatch(post);
    expect(h.session.status).toBe("running");
    await h.draw(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(1000);
    await queued;
    expect(h.pty.writes.some((s) => s.includes("after file approval"))).toBe(true);
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});

test("C-ATTN-02 a main-session permission for a new tool stays blocked until an accepted owning Stop", async () => {
  const h = await replay("off", undefined, {
    tool_name: "FutureTool",
    tool_input: { context: { title: "test" } },
  });
  try {
    expect((await h.request()).exitCode).toBe(0);
    expect(h.session.status).toBe("blocked");
    await h.dispatch({ ...h.pre, hook_event_name: "PostToolUse", tool_response: "done" });
    expect(h.session.status).toBe("blocked");
    const stop = {
      session_id: h.pre["session_id"],
      prompt_id: h.pre["prompt_id"],
      hook_event_name: "Stop",
      stop_hook_active: false,
      last_assistant_message: "done",
    };
    await h.dispatch({ ...stop, prompt_id: "unrelated" });
    expect(h.session.status).toBe("blocked");
    expect((await h.dispatch(stop)).exitCode).toBe(0);
    expect(h.session.status).not.toBe("blocked");
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});

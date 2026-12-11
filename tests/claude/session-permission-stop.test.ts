/** Stop readiness retains Claude's private permission ownership (C-ATTN-02). */
import { afterEach, expect, test, vi } from "vitest";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { resetFakes } from "./helpers.ts";
import { replay } from "./permission-replay.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test("C-ATTN-02 an ID-less Stop keeps a private pre-tool hold until the owning Stop", async () => {
  const h = await replay("off");
  try {
    const stop = {
      hook_event_name: "Stop",
      session_id: h.pre["session_id"],
      stop_hook_active: false,
      last_assistant_message: "done",
    };
    const before = [...h.pty.writes];
    const statuses: string[] = [];
    h.session.on("status", ({ status }) => statuses.push(status));
    const queued = h.session.sendMessage("after the owning Stop");
    void queued.catch(() => {});
    expect((await h.dispatch(stop)).exitCode).toBe(0);
    expect(h.session.status).toBe("running");
    expect(statuses).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(h.pty.writes).toEqual(before);

    expect((await h.dispatch({ ...stop, prompt_id: h.pre["prompt_id"] })).exitCode).toBe(0);
    expect(statuses).toContain("ready");
    await h.draw(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(1000);
    await queued;
    expect(h.pty.writes.some((data) => data.includes("after the owning Stop"))).toBe(true);
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});

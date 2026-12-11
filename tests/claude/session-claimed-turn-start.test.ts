/** Native starts and endings are attributed before rendered work (C-HOOK-11). */
import { afterEach, expect, test, vi } from "vitest";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test.each([
  "ready",
  "running",
] as const)("C-HOOK-11 a committed autonomous root holds ordinary input while its predecessor is %s", async (prior) => {
  const h = await startPromptActivitySession();
  try {
    await h.hook({ hook_event_name: "SessionStart", source: "startup" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    if (prior === "running") {
      const previous = h.session.sendMessage("first");
      await vi.advanceTimersByTimeAsync(200);
      await previous;
      await h.submit("first", "predecessor");
    }
    expect(h.session.status).toBe(prior);
    const before = h.pty.writes.length;
    h.append({
      type: "user",
      uuid: "background-poll",
      promptId: "background",
      rowSource: "harness",
      message: { role: "user", content: [] },
    });
    // A predecessor Stop scans the successor root before reaching its completion boundary.
    await h.hook({ hook_event_name: "Stop", prompt_id: "predecessor" });
    expect(h.session.status).toBe("running");
    if (prior === "ready")
      expect(h.session.statusDecisions().at(-1)?.evidence).toBe("transcript_turn_started");
    const queued = h.session.sendMessage("after");
    void queued.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(200);
    expect(h.pty.writes.slice(before)).toEqual([]);
    await h.hook({ hook_event_name: "Stop", prompt_id: "background" });
    await vi.advanceTimersByTimeAsync(200);
    await queued;
    expect(h.pty.writes.slice(before)).toEqual(["\x1b[200~after\x1b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

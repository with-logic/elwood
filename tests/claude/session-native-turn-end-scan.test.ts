/** A successor row committed during PTY rendering owns the queue before native completion (C-TURN-01). */
import { afterEach, expect, test, vi } from "vitest";
import { RenderCursor } from "../../src/terminal/render-cursor.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession, user } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
  resetFakes();
});

test.each([
  "Stop",
  "StopFailure",
])("C-TURN-01 %s reconciles the transcript after pending rendering", async (ending) => {
  const h = await startPromptActivitySession();
  const waiting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  try {
    await h.submit("outgoing", "old");
    const queued = h.session.sendMessage("after successor");
    void queued.catch(() => {});
    vi.spyOn(RenderCursor.prototype, "renderReceivedPty").mockImplementationOnce(() => {
      waiting.resolve();
      return release.promise;
    });
    const pending = h.hook({ hook_event_name: ending, prompt_id: "old" });
    await waiting.promise;
    h.append(user("successor", []));
    release.resolve();
    await pending;
    expect(h.session.statusDecisions().at(-1)).toMatchObject({
      evidence: "transcript_turn_started",
    });
    expect(h.pty.writes).toEqual([]);
    await h.hook({ hook_event_name: "Stop", prompt_id: "successor" });
    await queued;
    expect(h.pty.writes).toEqual(["\x1b[200~after successor\x1b[201~", "\r"]);
  } finally {
    release.resolve();
    await h.session.kill();
  }
});

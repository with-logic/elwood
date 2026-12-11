/** A transcript-driven end arms the auto-mode stable-composer hold (C-ATTN-10). */
import { afterEach, expect, test, vi } from "vitest";
import { turnEndSettleMs } from "../../src/claude/session/turn-end-hold.ts";
import { resetFakes } from "./helpers.ts";
import { captureClaudeScan, startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
  resetFakes();
});

test("C-ATTN-10 a live transcript interrupt holds the queued paste through auto-mode composer settling", async () => {
  const scan = captureClaudeScan();
  const h = await startPromptActivitySession({ permissionMode: "auto" });
  try {
    await h.submit("working", "active");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const queued = h.session.sendMessage("after interrupt");
    void queued.catch(() => {});
    h.append({
      type: "user",
      promptId: "active",
      rowSource: "harness",
      interruptedMessageId: "interrupted",
    });
    scan();
    expect(h.session.statusDecisions()).toContainEqual(
      expect.objectContaining({
        evidence: "transcript_turn_ended",
        from: "running",
        to: "ready",
      }),
    );
    await vi.advanceTimersByTimeAsync(turnEndSettleMs - 1);
    expect(h.pty.writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(turnEndSettleMs * 2);
    await queued;
    expect(h.pty.writes).toEqual(["\x1b[200~after interrupt\x1b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

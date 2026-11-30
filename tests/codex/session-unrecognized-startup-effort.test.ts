/** The startup block survives a native footer until its effort is configured (C-ATTN-11). */
import { expect, test, vi } from "vitest";
import { startCodex } from "../../src/index.ts";
import { effortDefault, effortLow, initialSize, paint, paste } from "./effort-footer.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

test("C-ATTN-11 the default footer cannot clear an existing startup block", async () => {
  installFakes();
  const session = await startCodex({ cwd: tempDir(), initialSize, reasoningEffort: "low" });
  const queued = session.sendMessage("after configuration");
  void queued.catch(() => undefined);
  try {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    vi.useFakeTimers();
    const ready = session.waitForStatus((status) => status === "ready");
    void ready.catch(() => undefined);
    const pty = ptys[0]!;
    pty.emitData("Now using node v22.11.0 (npm v10.9.0)\r\n");
    await vi.advanceTimersByTimeAsync(10_100);
    expect(session.status).toBe("blocked");

    pty.emitData(paint(effortDefault));
    await vi.advanceTimersByTimeAsync(500);
    expect(session.status).toBe("blocked");
    expect(pty.writes).not.toContain(paste);

    pty.emitData(paint(effortLow));
    await vi.advanceTimersByTimeAsync(500);
    expect(await ready).toBe("ready");
    await queued;
    expect(pty.writes).toContain(paste);
  } finally {
    vi.useRealTimers();
    await session.teardown();
    resetFakes();
  }
});

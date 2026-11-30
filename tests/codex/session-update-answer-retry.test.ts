/** A fresh native draw must authorize every structured update key (PRD §5.13, C-ATTN-13). */
import { afterEach, expect, test, vi } from "vitest";
import { firstKeyDelayMs } from "../../src/codex/update-prompt.ts";
import { resetFakes } from "./helpers.ts";
import { answerFailed, down, listedOnFakeTimers } from "./update-answer-fixture.ts";
import { closing, skippedComposer } from "./update-dialog-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test.each([
  ["no PTY output", ""],
  ["control-only PTY output", "\u001b[?25l"],
])("C-ATTN-13 a new API attempt after %s cannot reuse the previous key's draw", async (_name, data) => {
  const { session, pty, answer, paint, paintOffer } = await listedOnFakeTimers();
  await closing(session, async () => {
    const timeoutMs = firstKeyDelayMs + 200;
    const first = answer("Skip", { timeoutMs });
    await vi.advanceTimersByTimeAsync(timeoutMs);
    expect(await first).toEqual(answerFailed("native_acceptance"));
    expect(pty.writes).toEqual([down, "2"]);
    if (data !== "") pty.emitData(data);
    await vi.advanceTimersByTimeAsync(50);

    const stale = answer("Skip", { timeoutMs });
    await vi.advanceTimersByTimeAsync(timeoutMs);
    expect(pty.writes).toEqual([down, "2"]);
    expect(await stale).toEqual(answerFailed("frame"));

    await paintOffer();
    const redrawn = answer("Skip");
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(pty.writes).toEqual([down, "2", "2"]);
    await paint(skippedComposer);
    expect(await redrawn).toBe("answered");
  });
});

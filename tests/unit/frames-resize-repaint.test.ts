/**
 * While the CLI's repaint after Elwood's own resize may not have landed, the session's frame
 * observer classifies no frame: the render the wait ends with brings the frame to classify
 * (C-PTY-09, PRD §5.3).
 */
import { expect, test, vi } from "vitest";
import { claudeScreenFactTable, claudeTrustClearance } from "../../src/claude/screen-table.ts";
import { AttentionWatcher } from "../../src/core/attention.ts";
import { TurnStateWatcher } from "../../src/core/turn-state.ts";
import { createSessionFrameObserver } from "../../src/runtime/session/frames.ts";
import { createReadinessGate } from "../../src/runtime/session/readiness.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";
import { resizeRepaintMs } from "../../src/terminal/resize-repaint.ts";
import { idleStartupAutomation } from "../fixtures/startup-automation.ts";
import { claudeComposer } from "../fixtures/trust-composer.ts";

test("C-PTY-09 the frame observer classifies no frame during the repaint wait", async () => {
  const terminal = createHeadlessTerminal({ cols: 80, rows: 24 }, () => {});
  await terminal.writeOutput("painted");
  const readiness = createReadinessGate(() => {}, false);
  const classified = vi.spyOn(readiness, "observeReadinessFrame");
  const active = {
    terminal,
    closing: new AbortController(),
    inputBlocking: false,
    automationInputBlocking: false,
    status: "ready" as const,
    submitEvidence: vi.fn(),
  };
  const automation = idleStartupAutomation<"claude">();
  const frames = createSessionFrameObserver(
    {
      turn: new TurnStateWatcher(),
      attention: new AttentionWatcher(),
      table: claudeScreenFactTable,
      agent: "claude",
      elwoodSessionId: "test",
      emitActivity() {},
      warnings: { emitWarnings() {} },
    },
    () => active,
    () => automation,
    readiness,
    claudeTrustClearance,
  );
  vi.useFakeTimers();
  try {
    terminal.resize({ cols: 90, rows: 24 });
    frames.observe({ text: "cut short", title: "" });
    frames.observe({ text: claudeComposer, title: "" });
    frames.refresh();
    await vi.advanceTimersByTimeAsync(resizeRepaintMs);
    expect(classified).not.toHaveBeenCalled();
    frames.observe({ text: claudeComposer, title: "" }); // the session's wake re-renders
    expect(classified).toHaveBeenCalledOnce();
    expect(classified.mock.calls[0]?.[2]).toBe(claudeComposer);
  } finally {
    vi.useRealTimers();
    readiness.ready.cancel();
    terminal.dispose();
  }
});

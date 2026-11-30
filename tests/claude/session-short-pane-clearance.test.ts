/** Public input holds across footerless Claude repaints (PRD §5.4, C-API-55 and C-ATTN-02). */
import { expect, test, vi } from "vitest";
import { startClaude } from "../../src/index.ts";
import { capture, nativeRows } from "../fixtures/claude-footerless-composer.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { claudePickerViewport } from "../helpers/model-dialog-viewports.ts";
import { asScreen } from "../helpers/model-pickers.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { instructionsLoaded } from "./login-helpers.ts";

test("C-API-55 a closed foreign picker releases a queued message in a footerless pane", async () => {
  installFakes();
  const cwd = tempDir();
  const session = await startClaude({ cwd, initialSize: { cols: 120, rows: 30 } });
  const pty = ptys[0]!;
  try {
    await pty.dispatchHook(session.elwoodSessionId, instructionsLoaded(cwd));
    await expect.poll(() => session.status).toBe("ready");
    pty.emitData(asScreen(claudePickerViewport));
    await session.terminal.settled();
    vi.useFakeTimers();
    const sent = session.sendMessage("after the picker");
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(250);
    expect(pty.writes).toEqual([]);

    await session.resize({ cols: 100, rows: 9 });
    pty.emitData(nativeFrameOutput(capture(nativeRows)));
    await vi.advanceTimersByTimeAsync(800);
    expect(pty.writes).toEqual(["\u001b[200~after the picker\u001b[201~", "\r"]);
    await sent;
  } finally {
    vi.useRealTimers();
    await session.stop();
    resetFakes();
  }
});

const partialPermissionRows = [
  ...nativeRows.slice(0, 4),
  " Do you want to proceed?",
  " ❯ 1. Yes",
  ...nativeRows.slice(-3),
];

test("C-ATTN-02 an incomplete permission repaint retains a held message", async () => {
  installFakes();
  const cwd = tempDir();
  const session = await startClaude({ cwd, initialSize: { cols: 100, rows: 9 } });
  const pty = ptys[0]!;
  try {
    await pty.dispatchHook(session.elwoodSessionId, instructionsLoaded(cwd));
    await expect.poll(() => session.status).toBe("ready");
    pty.emitData(
      asScreen(
        " Bash command\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel · Tab to amend",
      ),
    );
    await expect.poll(() => session.status).toBe("blocked");
    vi.useFakeTimers();
    const sent = session.sendMessage("after permission");
    void sent.catch(() => undefined);

    pty.emitData(nativeFrameOutput(capture(partialPermissionRows)));
    await vi.advanceTimersByTimeAsync(300);
    expect(session.status).toBe("blocked");
    expect(pty.writes).toEqual([]);

    pty.emitData(nativeFrameOutput(capture(nativeRows)));
    await vi.advanceTimersByTimeAsync(300);
    await sent;
    expect(pty.writes).toEqual(["\u001b[200~after permission\u001b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await session.stop();
    resetFakes();
  }
});

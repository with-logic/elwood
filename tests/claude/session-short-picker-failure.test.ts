/** Replay the short-pane /model timeout and cleanup seen on Claude 2.1.345 (PRD §5.3, C-API-55). */
import { afterEach, expect, test, vi } from "vitest";
import { ElwoodError, startClaude } from "../../src/index.ts";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { asScreen } from "../helpers/model-pickers.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { ready } from "./login-helpers.ts";

afterEach(resetFakes);

test("C-API-55 a footer-cut picker times out, closes once and releases a message at the same height", async () => {
  installFakes();
  const cwd = tempDir();
  const session = await startClaude({ cwd, initialSize: { cols: 100, rows: 30 } });
  const pty = ptys[0]!;
  try {
    await ready(cwd, session);
    await session.resize({ cols: 100, rows: 10 });
    vi.useFakeTimers();
    const rejected = session.listModels({ timeoutMs: 5000 }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes.join("")).toBe("/model\r");
    const cut = capturedFrame("claude-2.1.345/model-picker/short-pane-cut-10").trimEnd();
    pty.emitData(asScreen(cut));
    await vi.advanceTimersByTimeAsync(100);
    expect(session.terminal.snapshot().text).toContain("Select model");
    expect(session.terminal.snapshot().text).not.toMatch(/Esc to cancel/i);
    const message = session.sendMessage("Reply with exactly OK.");
    void message.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(pty.writes.join("")).toBe("/model\r\u001b");
    pty.emitData(
      `\x1b[2J\x1b[H${claudeTty(capturedFrame("claude-2.1.345/model-picker/short-pane-closed-10").trimEnd())}`,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    const error = await rejected;
    expect(error).toBeInstanceOf(ElwoodError);
    expect(error).toMatchObject({
      code: "model_automation_failed",
      message: expect.stringContaining("model picker was open in a layout Elwood could not parse"),
    });
    expect(session.terminal.snapshot().text).not.toContain("Select model");
    expect(pty.size).toEqual({ cols: 100, rows: 10 });
    expect(pty.writes.join("")).toBe(
      "/model\r\u001b\u001b[200~Reply with exactly OK.\u001b[201~\r",
    );
    await message;
    const submitted = vi.fn();
    session.on("hook:UserPromptSubmit", submitted);
    await pty.dispatchHook(session.elwoodSessionId, {
      hook_event_name: "UserPromptSubmit",
      session_id: "claude-1",
      cwd,
      prompt: "Reply with exactly OK.",
    });
    expect(submitted).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ prompt: "Reply with exactly OK." }),
    );
  } finally {
    vi.useRealTimers();
    await session.stop();
  }
});

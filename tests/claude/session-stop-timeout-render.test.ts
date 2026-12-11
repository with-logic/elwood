/** The bridge render wait must not extend a timed-out Stop handler’s input grant (PRD §6.3). */
import { afterEach, expect, test, vi } from "vitest";
import { startClaude } from "../../src/index.ts";
import { renderCursorOf } from "../../src/terminal/render-cursor.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetFakes();
});

test("C-HOOK-04 a timed-out Stop cannot submit input while the native end waits for rendering", async () => {
  installFakes();
  const cwd = tempDir();
  const entered = Promise.withResolvers<void>();
  const resumeHandler = Promise.withResolvers<void>();
  const render = Promise.withResolvers<void>();
  const timeouts: string[] = [];
  let lateError: unknown;
  const session = await startClaude({
    cwd,
    hookTimeoutMs: 50,
    hooks: {
      Stop: async () => {
        entered.resolve();
        await resumeHandler.promise;
        try {
          await session.sendPrompt("stale input", { images: [{ path: "/missing/stale.png" }] });
        } catch (error) {
          lateError = error;
        }
      },
    },
  });
  session.on("hookError", (error) => timeouts.push(error.category));
  const cursor = renderCursorOf(session.terminal.xterm)!;
  const rendering = vi.spyOn(cursor, "renderReceivedPty").mockReturnValueOnce(render.promise);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const stop = ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "Stop",
    session_id: "native",
    cwd,
    stop_hook_active: false,
  });
  try {
    await entered.promise;
    await vi.advanceTimersByTimeAsync(51);
    expect(timeouts).toEqual(["timeout"]);
    expect(rendering).toHaveBeenCalledOnce();
    resumeHandler.resolve();
    await vi.advanceTimersByTimeAsync(1);
    expect(lateError).toMatchObject({ code: "wait_timeout" });
    expect(ptys[0]!.writes).toEqual([]);
  } finally {
    render.resolve();
    resumeHandler.resolve();
    await stop;
    vi.useRealTimers();
    await session.kill();
  }
});

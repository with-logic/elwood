/** A delayed Stop can only release the queue for its own Codex turn (PRD §5.3). */
import { expect, test, vi } from "vitest";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, ptys } from "./helpers.ts";

test("an older Stop arriving after a successor's submit hook keeps the queued message held", async () => {
  const { session, writes } = await start();
  await becomeReady(session.elwoodSessionId, session.cwd);
  const hook = (event: Record<string, unknown>) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      session_id: "codex-1",
      cwd: session.cwd,
      ...event,
    });
  const sent = session.sendMessage("first");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  await hook({ hook_event_name: "UserPromptSubmit", turn_id: "A", prompt: "first" });
  const successor = session.sendPrompt("second");
  const held = session.sendMessage("third");
  void held.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await successor;
  await hook({ hook_event_name: "UserPromptSubmit", turn_id: "B", prompt: "second" });
  await hook({ hook_event_name: "Stop", turn_id: "A", stop_hook_active: false });
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste("first"), "\r", paste("second"), "\r"]);
  expect(session.status).toBe("running");
  await hook({ hook_event_name: "Stop", turn_id: "B", stop_hook_active: false });
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste("first"), "\r", paste("second"), "\r", paste("third"), "\r"]);
  await held;
});

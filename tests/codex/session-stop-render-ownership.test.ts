/** Fresh rendered edges may complete an Enter scoped to the live, owning Stop (C-HOOK-11/15). */
import { expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { start } from "./backstop-harness.ts";
import { becomeReady, ptys } from "./helpers.ts";

const working = tty(capturedFrame("codex-0.174.0/composer/working-70"));

test.each([
  { source: "owning", nativeSessionId: "codex-1", turnId: "active", expected: "ready" },
  { source: "foreign", nativeSessionId: "other-session", turnId: "active", expected: "running" },
  { source: "other-turn", nativeSessionId: "codex-1", turnId: "other-turn", expected: "running" },
  { source: "retired", nativeSessionId: "codex-1", turnId: "retired", expected: "running" },
])("C-HOOK-15 rendered completion after physical input from the $source Stop leaves Codex $expected", async ({
  nativeSessionId,
  turnId,
  expected,
}) => {
  const { session, paint } = await start();
  const hook = (event: Record<string, unknown>) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      cwd: session.cwd,
      session_id: "codex-1",
      ...event,
    });
  await becomeReady(session.elwoodSessionId, session.cwd);
  await hook({ hook_event_name: "UserPromptSubmit", turn_id: "retired", prompt: "old" });
  await hook({ hook_event_name: "Stop", turn_id: "retired", stop_hook_active: false });
  const first = session.sendPrompt("first");
  await vi.advanceTimersByTimeAsync(150);
  await first;
  await hook({ hook_event_name: "UserPromptSubmit", turn_id: "active", prompt: "first" });
  await paint(working);
  const handler = Promise.withResolvers<void>();
  session.on("hook:Stop", async () => {
    const sent = session.sendPrompt("new prompt");
    handler.resolve();
    await sent;
    return { decision: "block", reason: "follow up" };
  });
  const stopping = hook({
    hook_event_name: "Stop",
    session_id: nativeSessionId,
    turn_id: turnId,
    stop_hook_active: false,
  });
  await handler.promise;
  await vi.advanceTimersByTimeAsync(250);
  await stopping;
  await paint(working);
  await paint(codexTty(codexComposer));
  expect(session.status).toBe(expected);
});

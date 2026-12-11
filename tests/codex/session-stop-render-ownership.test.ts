/** Fresh rendered edges may complete an Enter scoped to the live, owning Stop (C-HOOK-11/15). */
import { expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { ptys } from "./helpers.ts";
import { launch } from "./rollout-turns-harness.ts";

const working = tty(capturedFrame("codex-0.174.0/composer/working-70"));

test.each([
  "owning",
  "foreign",
  "other-turn",
  "retired",
] as const)("C-HOOK-15 a fresh rendered completion after input from a %s Stop keeps its ownership", async (source) => {
  const { session, attach, paint, stopHook } = await launch();
  const hook = (event: Record<string, unknown>) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      cwd: session.cwd,
      session_id: "codex-1",
      ...event,
    });
  await attach();
  await hook({ hook_event_name: "UserPromptSubmit", turn_id: "retired", prompt: "old" });
  await stopHook("retired");
  const first = session.sendPrompt("first");
  await vi.advanceTimersByTimeAsync(150);
  await first;
  await hook({ hook_event_name: "UserPromptSubmit", turn_id: "active", prompt: "first" });
  await paint(working);
  session.on("hook:Stop", async () => {
    await session.sendPrompt("new prompt");
    return { decision: "block", reason: "follow up" };
  });
  const stopping = hook({
    hook_event_name: "Stop",
    session_id: source === "foreign" ? "other-session" : "codex-1",
    turn_id: source === "retired" || source === "other-turn" ? source : "active",
    stop_hook_active: false,
  });
  await vi.advanceTimersByTimeAsync(250);
  await stopping;
  await paint(working);
  await paint(codexTty(codexComposer));
  expect(session.status).toBe(source === "owning" ? "ready" : "running");
});

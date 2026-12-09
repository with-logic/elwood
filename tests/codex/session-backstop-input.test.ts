/**
 * A prompt the readiness backstop's release sends to a Codex session, including a `sendPrompt`
 * that waited for it outside the readiness queue, is confirmed only by Codex's own hooks: a
 * `UserPromptSubmit` echoing it, or a `Stop`. With neither within 30 seconds of its Enter the
 * session warns once (PRD §5.3, §5.7, C-API-77).
 */
import { expect, test, vi } from "vitest";
import type { CodexHookEventFor } from "../../src/index.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { paste, start, unknown } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";

/** A session whose backstop released a `sendPrompt` onto a screen Elwood does not recognize. */
async function released() {
  const started = await start();
  const sent = started.session.sendPrompt("hello");
  await started.paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(21_100);
  await sent;
  // The release sent the paste and its Enter.
  if (started.writes().join("") !== `${paste("hello")}\r`)
    throw new Error("The backstop's release did not send the message.");
  const { cwd, elwoodSessionId } = started.session;
  const hook = (event: CodexHookEventFor<"UserPromptSubmit"> | CodexHookEventFor<"Stop">) =>
    ptys[0]!.dispatchHook(elwoodSessionId, event);
  const unconfirmed = () =>
    started.warnings.filter(({ code }) => code === "backstop_input_unconfirmed");
  return { ...started, cwd, hook, unconfirmed };
}

test("C-API-77 Codex input the backstop sent that no hook confirms warns once, 30 s after its Enter", async () => {
  const { session, unconfirmed } = await released();
  await vi.advanceTimersByTimeAsync(28_000);
  expect(unconfirmed()).toEqual([]);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(unconfirmed()).toEqual([
    expect.objectContaining({
      elwoodSessionId: session.elwoodSessionId,
      agent: "codex",
      code: "backstop_input_unconfirmed",
      message:
        "Elwood sent input at the readiness backstop, but neither Codex's UserPromptSubmit hook nor a Stop confirmed it within 30 seconds, so Codex may not have received it.",
    }),
  ]);
});

test("C-API-77 Codex's UserPromptSubmit echoing input the backstop sent confirms it", async () => {
  const { cwd, hook, unconfirmed } = await released();
  await hook({
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    cwd,
    model: "gpt-5.3-codex",
    turn_id: "turn-1",
    prompt: "hello",
  });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(unconfirmed()).toEqual([]);
});

test("C-API-77 Codex's Stop after input the backstop sent confirms it", async () => {
  const { cwd, hook, unconfirmed } = await released();
  await hook({
    hook_event_name: "Stop",
    session_id: "codex-1",
    cwd,
    turn_id: "turn-1",
    stop_hook_active: false,
  });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(unconfirmed()).toEqual([]);
});

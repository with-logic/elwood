/**
 * A prompt the readiness backstop's release sends to a Codex session, including a `sendPrompt`
 * that waited for it outside the readiness queue, is confirmed only by Codex's own hooks: a
 * `UserPromptSubmit` echoing it, or a `Stop`. With neither within 30 seconds of its Enter the
 * session warns once (PRD §5.3, §5.7, C-API-77).
 */
import { expect, test, vi } from "vitest";
import type { CodexHookEventFor, ElwoodDeliveryEvent } from "../../src/index.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { paste, start, unknown } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { ownershipHooks } from "./ownership-hooks.ts";

/** A session whose backstop released a `sendPrompt` of `text` onto a screen it does not know. */
async function released(text = "hello") {
  const started = await start();
  const receipts: ElwoodDeliveryEvent[] = [];
  started.session.on("delivery", (event) => receipts.push(event));
  const sent = started.session.sendPrompt(text, { sendId: "backstop" });
  await started.paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(21_100);
  await sent;
  // The release sent the paste and its Enter.
  if (started.writes().join("") !== `${paste(text)}\r`)
    throw new Error("The backstop's release did not send the message.");
  const { cwd, elwoodSessionId } = started.session;
  const hook = (event: CodexHookEventFor<"UserPromptSubmit"> | CodexHookEventFor<"Stop">) =>
    ptys[0]!.dispatchHook(elwoodSessionId, event);
  const unconfirmed = () =>
    started.warnings.filter(({ code }) => code === "backstop_input_unconfirmed");
  return { ...started, receipts, cwd, hook, unconfirmed };
}

test("C-API-77 Codex input the backstop sent that no hook confirms warns once, 30 s after its Enter", async () => {
  const { session, receipts, unconfirmed } = await released();
  await vi.advanceTimersByTimeAsync(28_000);
  expect(unconfirmed()).toEqual([]);
  const expected = [{ sendId: "backstop", outcome: "unconfirmed", reason: "untracked" }];
  expect(receipts).toMatchObject(expected);
  const statusBeforeWarning = session.status;
  await vi.advanceTimersByTimeAsync(2_000);
  expect(unconfirmed()).toEqual([
    expect.objectContaining({
      elwoodSessionId: session.elwoodSessionId,
      agent: "codex",
      code: "backstop_input_unconfirmed",
      message:
        "Elwood sent input at the readiness backstop, but neither Codex's UserPromptSubmit hook nor a Stop confirmed it within 30 seconds, so Codex may not have received it. Elwood does not resend it: check the screen, and send it again if it was lost.",
    }),
  ]);
  expect(session.status).toBe(statusBeforeWarning);
  expect(receipts).toMatchObject(expected);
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

test.each([
  ["line one\nline two", 0],
  ["line one\nline two plus a suffix", 1],
])("C-API-77 Codex's hook echo %j for a padded CRLF paste produces %i unconfirmed warnings", async (nativePrompt, warnings) => {
  // A rejected turn fires no Stop: only the echo, compared as §5.8 does, can confirm it.
  const { cwd, hook, unconfirmed } = await released("  line one\r\nline two\n");
  await hook({
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    cwd,
    model: "gpt-5.3-codex",
    turn_id: "turn-1",
    prompt: nativePrompt,
  });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(unconfirmed()).toHaveLength(warnings);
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

test("C-API-77 two backstop Enters keep the queue held through the predecessor's delayed Stop", async () => {
  const { session, writes } = await released("first");
  const { submit, stop } = ownershipHooks(session);
  const second = session.sendPrompt("second");
  const third = session.sendMessage("held");
  void third.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await second;
  await submit("A", "first");
  await stop("A");
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste("first"), "\r", paste("second"), "\r"]);
  expect(session.status).toBe("running");
  await submit("B", "second");
  await stop("B");
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste("first"), "\r", paste("second"), "\r", paste("held"), "\r"]);
  await third;
});

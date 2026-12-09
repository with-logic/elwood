/**
 * A message the readiness backstop's release sends to a Claude session is confirmed only by
 * Claude's own hooks: a `UserPromptSubmit` echoing it, or a `Stop`. With neither within 30
 * seconds of its Enter the session warns once and stays `running`. A message readiness sent onto
 * Claude's verified composer is not watched, and a session stopped first warns about nothing
 * (PRD §5.3, §5.7, C-API-77).
 */
import { expect, test, vi } from "vitest";
import type { ClaudeHookEventFor, ElwoodDeliveryEvent } from "../../src/index.ts";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { paste, start, unknown } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";

/** A session whose backstop released `text` onto a screen Elwood does not recognize. */
async function released(text = "hello") {
  const started = await start();
  const receipts: ElwoodDeliveryEvent[] = [];
  started.session.on("delivery", (event) => receipts.push(event));
  const sent = started.session.sendMessage(text, { sendId: "backstop" });
  await started.paint(unknown);
  await vi.advanceTimersByTimeAsync(16_000);
  await sent;
  // The release sent the paste and its Enter.
  if (started.writes().join("") !== `${paste(text)}\r`)
    throw new Error("The backstop's release did not send the message.");
  const { cwd, elwoodSessionId } = started.session;
  const prompt = (text: string) =>
    ptys[0]!.dispatchHook(elwoodSessionId, {
      hook_event_name: "UserPromptSubmit",
      session_id: "claude-1",
      cwd,
      prompt: text,
    } satisfies ClaudeHookEventFor<"UserPromptSubmit">);
  const unconfirmed = () =>
    started.warnings.filter(({ code }) => code === "backstop_input_unconfirmed");
  return { ...started, receipts, prompt, unconfirmed };
}

test("C-API-77 Claude input the backstop sent that no hook confirms warns once, 30 s after its Enter", async () => {
  const { session, statuses, receipts, prompt, unconfirmed } = await released();
  await prompt("not the message");
  await vi.advanceTimersByTimeAsync(28_000);
  expect(unconfirmed()).toEqual([]);
  const expected = [{ sendId: "backstop", outcome: "unconfirmed", reason: "untracked" }];
  expect(receipts).toMatchObject(expected);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(unconfirmed()).toEqual([
    {
      elwoodSessionId: session.elwoodSessionId,
      agent: "claude",
      source: "lifecycle",
      code: "backstop_input_unconfirmed",
      severity: "warning",
      message:
        "Elwood sent input at the readiness backstop, but neither Claude's UserPromptSubmit hook nor a Stop confirmed it within 30 seconds, so Claude may not have received it. Elwood does not resend it: check the screen, and send it again if it was lost.",
      raw: "backstop_input_unconfirmed",
    },
  ]);
  expect(statuses.at(-1)).toBe("running");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(unconfirmed()).toHaveLength(1);
  expect(receipts).toMatchObject(expected);
});

test("C-API-77 Claude's UserPromptSubmit echoing input the backstop sent confirms it", async () => {
  const { prompt, unconfirmed } = await released();
  await prompt("hello");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(unconfirmed()).toEqual([]);
});

test.each([
  ["tab    here\nsecond", 0],
  ["tab    here", 1],
])("C-API-77 Claude's hook prompt %j for a tabbed CRLF paste leaves the warning count at %i", async (nativePrompt, warningCount) => {
  // Claude's composer writes a tab as four spaces and CRLF as LF; the exact text would not match.
  const { prompt, unconfirmed } = await released("tab\there\r\nsecond");
  await prompt(nativePrompt);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(unconfirmed()).toHaveLength(warningCount);
});

test("C-API-77 a Claude session stopped before the bound warns about nothing", async () => {
  const { session, unconfirmed } = await released();
  await session.teardown();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(unconfirmed()).toEqual([]);
});

test("C-API-77 a message readiness sends onto Claude's verified composer is not watched", async () => {
  const { session, statuses, paint, writes, warnings } = await start();
  const sent = session.sendMessage("hello");
  await paint(claudeTty(claudeComposer));
  await vi.advanceTimersByTimeAsync(12_000);
  await sent;
  expect(statuses).toContain("ready");
  expect(writes()).toEqual([paste("hello"), "\r"]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(warnings.map(({ code }) => code)).not.toContain("backstop_input_unconfirmed");
});

/**
 * Once a start has shown one of Codex's sign-in pages, its reports at the readiness deadline
 * and at the backstop carry `[REDACTED: start showed a sign-in screen]`, not a screen: above
 * all its API key page, which shows a key from `OPENAI_API_KEY` unmasked in whatever format it
 * has, which the `sk-` rule cannot know. A frame that quotes a sign-in phrase counts too. That holds after a resize Codex does not repaint, which can break
 * the page's phrases while part of the key stays (PRD §5.4, C-ATTN-06, C-ATTN-11).
 */
import { expect, test, vi } from "vitest";
import { codexStartupDenylistMatchers } from "../../src/codex/session/startup-denylist.ts";
import { redactedSignInScreenText } from "../../src/core/activity/startup.ts";
import type { ElwoodActivityEvent } from "../../src/index.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { signIn, start, unmatchedSignIn } from "./backstop-harness.ts";

/** A key that does not start with `sk-`, which the `sk-` rule leaves whole. */
const key = "azk-elwood-fake-0123456789abcdef";
const page = (name: string) => capturedFrame(`codex-0.174.0/startup/${name}`).trimEnd();
/** The detected-key capture, its masked key replaced by `key`, padded to the field's width. */
const keyPage = page("api-key-page-detected-70").replace(/sk-\[REDACTED\] */, (field) =>
  key.padEnd(field.length),
);
const bothRedacted = [
  ["initial_ready_deadline", redactedSignInScreenText],
  ["initial_ready_backstop", redactedSignInScreenText],
];

const reported = (activities: readonly ElwoodActivityEvent[]) =>
  activities.flatMap(({ kind, label, text }) =>
    kind === "unrecognized_startup" ? [[label, text]] : [],
  );

test("C-ATTN-06 the text in place of a sign-in screen is the one the PRD publishes", () => {
  expect(redactedSignInScreenText).toBe("[REDACTED: start showed a sign-in screen]");
});

test.each([
  ["API key page with a detected key", keyPage],
  ["API key page at 40 columns", page("api-key-page-40")],
  ["other sign-in choices at 40 columns", page("sign-in-other-40")],
  ["sign-in screen", signIn],
])("C-ATTN-06 C-ATTN-11 Codex's %s is reported without its text", async (_, screen) => {
  const { activities, paint } = await start({ readinessBackstopMs: 20_000 });
  await paint(tty(screen));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(reported(activities)).toEqual(bothRedacted);
  expect(JSON.stringify(activities)).not.toContain(key);
});

test.each([
  24, 16,
])("C-ATTN-06 the API key page narrowed to %i columns with no repaint is still reported without its text", async (cols) => {
  const { session, activities, paint } = await start({ readinessBackstopMs: 20_000 });
  await paint(tty(keyPage));
  await vi.advanceTimersByTimeAsync(5_000);
  // The terminal splits the welcome phrase mid-word, while part of the key stays on screen.
  await session.resize({ cols, rows: 30 });
  await vi.advanceTimersByTimeAsync(15_000);
  const narrowed = session.terminal.snapshot().text;
  expect(codexStartupDenylistMatchers.signInScreen(narrowed)).toBe(false);
  expect(narrowed).toContain("azk-elwood");
  expect(reported(activities)).toEqual(bothRedacted);
  expect(JSON.stringify(activities)).not.toMatch(/azk-elwood|0123456789/);
});

test("C-ATTN-06 a frame quoting a sign-in phrase is reported without its text", async () => {
  const { activities, paint } = await start({ readinessBackstopMs: 20_000 });
  await paint(tty("• Choose Sign in with ChatGPT, then rerun.\n\n› Ask anything"));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(reported(activities)).toEqual(bothRedacted);
});

test("C-ATTN-06 a screen after a sign-in screen is not reported either", async () => {
  const { activities, paint } = await start({ readinessBackstopMs: 20_000 });
  await paint(tty(signIn));
  await vi.advanceTimersByTimeAsync(2_000);
  await paint(tty(unmatchedSignIn));
  await vi.advanceTimersByTimeAsync(18_000);
  expect(reported(activities)).toEqual(bothRedacted);
});

test("C-ATTN-06 C-ATTN-11 a sign-in frame with its matched phrases changed is reported with its text", async () => {
  const { activities, paint } = await start({ readinessBackstopMs: 20_000 });
  await paint(tty(unmatchedSignIn));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(reported(activities)).toEqual([
    ["initial_ready_deadline", unmatchedSignIn],
    ["initial_ready_backstop", unmatchedSignIn],
  ]);
});

/**
 * Claude's API key question and login method choice are reported without their text at the
 * readiness deadline and at the backstop, as either can show a credential (PRD §5.4,
 * C-ATTN-06, C-ATTN-11). With its dialog footer the API key question is a recognized dialog,
 * which no `unrecognized_startup` activity reports; without it only the denylist holds it.
 */
import { expect, test, vi } from "vitest";
import { redactedSignInScreenText } from "../../src/core/activity/startup.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { loginMethod, start } from "./backstop-harness.ts";

/** A key that does not start with `sk-`, which the `sk-` rule leaves whole. */
const key = "azk-elwood-fake-0123456789abcdef";
/** The capture's masked key replaced by `key`, and its dialog footer removed. */
const apiKeyQuestion = capturedFrame("claude-2.1.339/startup/api-key-100")
  .trimEnd()
  .replace("sk-ant-...KEFAKE-elwoodcapture", key)
  .replace("Enter to confirm · Esc to cancel", "");

test("C-ATTN-06 the API key question shows the key it found", () => {
  expect(apiKeyQuestion).toContain(key);
});

test.each([
  ["API key question without its dialog footer", apiKeyQuestion],
  ["login method choice", loginMethod],
])("C-ATTN-06 C-ATTN-11 Claude's %s is reported without its text", async (_, screen) => {
  const { activities, paint } = await start();
  await paint(screen);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(
    activities.flatMap(({ kind, label, text }) =>
      kind === "unrecognized_startup" ? [[label, text]] : [],
    ),
  ).toEqual([
    ["initial_ready_deadline", redactedSignInScreenText],
    ["initial_ready_backstop", redactedSignInScreenText],
  ]);
  expect(JSON.stringify(activities)).not.toContain(key);
});

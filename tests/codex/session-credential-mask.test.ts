/**
 * Codex's startup reports mask each of the launch's credential values the screen shows whole, at
 * the readiness deadline and the backstop, a value wrapped across rows included, and keep a value
 * the launch did not report (PRD §5.4, C-ATTN-06, C-ATTN-11). With the test seam that hides
 * the sign-in screens from the reports' fixed text, Codex's API key page is masked the same way,
 * as a screen Elwood does not recognize would be (C-E2E-53). A launch whose count outnumbers its
 * records has its reports carry fixed text.
 */
import { expect, test, vi } from "vitest";
import {
  redactedSignInScreenText,
  unreportedCredentialsText,
} from "../../src/core/activity/startup.ts";
import type { ElwoodActivityEvent } from "../../src/index.ts";
import { setSignInScreensHiddenForTests } from "../../src/runtime/readiness/sign-in-screen-seam.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { queueLaunchCredentialRecords } from "../helpers/launch-handoff.ts";
import { start, unknown } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";

const key = "azk-elwood-fake-0123456789abcdef";
const other = "azk-elwood-other-0123456789abcdef";
/** The detected-key capture, its masked key replaced by `key`, padded to the field's width. */
const keyPage = capturedFrame("codex-0.174.0/startup/api-key-page-detected-70")
  .trimEnd()
  .replace(/sk-\[REDACTED\] */, (field) => key.padEnd(field.length));

const reported = (activities: readonly ElwoodActivityEvent[]) =>
  activities.flatMap(({ kind, label, text }) =>
    kind === "unrecognized_startup" ? [{ label, text }] : [],
  );

test("C-ATTN-06 C-ATTN-11 Codex's reports mask the launch's credential values", async () => {
  const { activities, paint } = await start({ readinessBackstopMs: 20_000 });
  queueLaunchCredentialRecords(ptys[0]!, [key]);
  const boxed = ` │ ${key.slice(0, 12)} │\n │ ${key.slice(12)} │`;
  await paint(tty(`${unknown}\n\n key ${key}, not ${other}\n${boxed}`));
  await vi.advanceTimersByTimeAsync(20_000);
  const reports = reported(activities);
  expect(reports.map(({ label }) => label)).toEqual([
    "initial_ready_deadline",
    "initial_ready_backstop",
  ]);
  for (const { text } of reports) {
    expect(text).toContain(`key [REDACTED], not ${other}`);
    expect(text).toMatch(/│ \[REDACTED\] │\n │ \[REDACTED\] *│/);
    expect(text).not.toContain(key.slice(12));
  }
});

test("C-ATTN-06 with the sign-in screens hidden, Codex's API key page has its key masked", async () => {
  expect(keyPage).toContain(key);
  setSignInScreensHiddenForTests(true);
  const { activities, paint } = await start({ readinessBackstopMs: 20_000 });
  queueLaunchCredentialRecords(ptys[0]!, [key]);
  await paint(tty(keyPage));
  await vi.advanceTimersByTimeAsync(20_000);
  const reports = reported(activities);
  expect(reports).toHaveLength(2);
  for (const { text } of reports) {
    expect(text).not.toBe(redactedSignInScreenText);
    expect(text).toContain("[REDACTED]");
    expect(text).not.toContain("azk-elwood");
  }
});

test("C-ATTN-06 a Codex report from a launch whose count outnumbers its records carries fixed text", async () => {
  const { activities, paint } = await start({ readinessBackstopMs: 20_000 });
  // One hash failed: the launch meant to report two values and wrote one record.
  queueLaunchCredentialRecords(ptys[0]!, [key], 2);
  await paint(tty(`${unknown}\n\n key ${key}, not ${other}`));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(reported(activities)).toEqual([
    { label: "initial_ready_deadline", text: unreportedCredentialsText },
    { label: "initial_ready_backstop", text: unreportedCredentialsText },
  ]);
});

/**
 * Claude's startup reports mask each of the launch's credential values the screen shows whole,
 * at the readiness deadline and the backstop (PRD §5.4, C-ATTN-06, C-ATTN-11). Before the launch
 * has reported its credentials, a report carries fixed text.
 */
import { expect, test, vi } from "vitest";
import { unreportedCredentialsText } from "../../src/core/activity/startup.ts";
import type { ElwoodActivityEvent } from "../../src/index.ts";
import { queueLaunchCredentialRecords } from "../helpers/launch-handoff.ts";
import { backstopMs, start, unknown } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";

const key = "azk-elwood-fake-0123456789abcdef";
const reported = (activities: readonly ElwoodActivityEvent[]) =>
  activities.flatMap(({ kind, label, text }) =>
    kind === "unrecognized_startup" ? [{ label, text }] : [],
  );

test("C-ATTN-06 C-ATTN-11 Claude's reports mask the launch's credential values", async () => {
  const { activities, paint } = await start();
  queueLaunchCredentialRecords(ptys[0]!, [key]);
  await paint(`${unknown}\r\n\r\n key=${key}`);
  await vi.advanceTimersByTimeAsync(backstopMs);
  const reports = reported(activities);
  expect(reports.map(({ label }) => label)).toEqual([
    "initial_ready_deadline",
    "initial_ready_backstop",
  ]);
  for (const { text } of reports) {
    expect(text).toContain("key=[REDACTED]");
    expect(text).not.toContain(key);
  }
});

test("C-ATTN-06 a Claude report from before the launch reported its credentials carries fixed text", async () => {
  const { activities, paint } = await start();
  // The startup files print a credential, then stall: no record, count or marker has come.
  ptys[0]!.pendingHandoffOutput = "";
  await paint(`${unknown}\r\n\r\n key=${key}`);
  await vi.advanceTimersByTimeAsync(backstopMs);
  expect(reported(activities)).toEqual([
    { label: "initial_ready_deadline", text: unreportedCredentialsText },
    { label: "initial_ready_backstop", text: unreportedCredentialsText },
  ]);
});

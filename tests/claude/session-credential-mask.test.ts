/**
 * Claude's startup reports mask each of the launch's credential values the screen shows whole,
 * at the readiness deadline and the backstop (PRD §5.4, C-ATTN-06, C-ATTN-11).
 */
import { expect, test, vi } from "vitest";
import { exportLaunchCredentials } from "../helpers/launch-handoff.ts";
import { backstopMs, start, unknown } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";

const key = "azk-elwood-fake-0123456789abcdef";

test("C-ATTN-06 C-ATTN-11 Claude's reports mask the launch's credential values", async () => {
  const { activities, paint } = await start();
  exportLaunchCredentials(ptys[0]!, [key]);
  await paint(`${unknown}\r\n\r\n key=${key}`);
  await vi.advanceTimersByTimeAsync(backstopMs);
  const reports = activities.flatMap(({ kind, label, text }) =>
    kind === "unrecognized_startup" ? [{ label, text }] : [],
  );
  expect(reports.map(({ label }) => label)).toEqual([
    "initial_ready_deadline",
    "initial_ready_backstop",
  ]);
  for (const { text } of reports) {
    expect(text).toContain("key=[REDACTED]");
    expect(text).not.toContain(key);
  }
});

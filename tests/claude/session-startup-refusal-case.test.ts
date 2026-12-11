/** Case changes on native Claude setup and sign-in screens (PRD §5.4, C-ATTN-06/14). */
import { expect, test, vi } from "vitest";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";

test.each([
  ["text-style-40", "Choose the text style", false],
  ["terminal-setup-100", "Use Claude Code's terminal setup?", false],
  ["login-method-100", "Select login method:", true],
  ["api-key-100", "Do you want to use this API key?", true],
] as const)("C-ATTN-06 C-ATTN-14 Claude holds input on %s when its heading changes case", async (name, heading, privateScreen) => {
  const h = await start({ initialSize: { cols: 200, rows: 45 } });
  const message = "after setup";
  const pending = h.session.sendMessage(message);
  void pending.catch(() => undefined);
  const screen = capturedFrame(`claude-2.1.339/startup/${name}`).trimEnd();
  expect(screen).toContain(heading);
  // An absent key hint leaves the denylist as the key page's only refusal.
  const layout =
    name === "api-key-100" ? screen.replace("Enter to confirm · Esc to cancel", "") : screen;
  await h.paint(layout.replace(heading, heading.toUpperCase()));

  await vi.advanceTimersByTimeAsync(backstopMs + 500);
  expect(h.warnings.map(({ code }) => code)).toContain("initial_ready_backstop");
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([]);
  if (privateScreen) {
    const reports = h.activities.filter(({ kind }) => kind === "unrecognized_startup");
    expect(reports.length).toBeGreaterThan(0);
    for (const report of reports)
      expect(report.text).toBe("[REDACTED: start showed a sign-in screen]");
  }

  await h.draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste(message), "\r"]);
  await pending;
});

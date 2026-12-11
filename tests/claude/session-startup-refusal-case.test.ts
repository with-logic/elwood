/** Case changes on native Claude setup and sign-in screens (PRD §5.4, C-ATTN-06/14). */
import { expect, test, vi } from "vitest";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";

const readScreen = (name: string) => capturedFrame(`claude-2.1.339/startup/${name}`).trimEnd();

// Remove the separate key hint so the key page relies on the denylist.
const apiKey = readScreen("api-key-100").replace("Enter to confirm · Esc to cancel", "");
const redacted = "[REDACTED: start showed a sign-in screen]";
const visibleText: unknown = expect.any(String);

test.each([
  ["text-style-40", readScreen("text-style-40"), "Choose the text style", visibleText],
  [
    "terminal-setup-100",
    readScreen("terminal-setup-100"),
    "Use Claude Code's terminal setup?",
    visibleText,
  ],
  ["login-method-100", readScreen("login-method-100"), "Select login method:", redacted],
  ["api-key-100", apiKey, "Do you want to use this API key?", redacted],
] as const)("C-ATTN-06 C-ATTN-14 Claude holds input on %s when its heading changes case", async (_name, screen, heading, reportText) => {
  const h = await start({ initialSize: { cols: 200, rows: 45 } });
  const message = "after setup";
  const pending = h.session.sendMessage(message);
  void pending.catch(() => undefined);
  expect(screen).toContain(heading);
  await h.paint(screen.replace(heading, heading.toUpperCase()));

  await vi.advanceTimersByTimeAsync(backstopMs + 500);
  expect(h.warnings.map(({ code }) => code)).toContain("initial_ready_backstop");
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([]);
  const reports = h.activities.filter(({ kind }) => kind === "unrecognized_startup");
  expect(reports.map(({ label, text }) => [label, text])).toEqual([
    ["initial_ready_deadline", reportText],
    ["initial_ready_backstop", reportText],
  ]);

  await h.draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste(message), "\r"]);
  await pending;
});

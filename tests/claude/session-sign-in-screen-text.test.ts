/**
 * Claude's API key question and login method choice are reported without their text at the
 * readiness deadline and at the backstop, as either can show a credential (PRD §5.4,
 * C-ATTN-06, C-ATTN-11). With its dialog footer the API key question is a recognized dialog,
 * which no `unrecognized_startup` activity reports; without it only the denylist holds it.
 */
import { expect, test, vi } from "vitest";
import { matchesClaudeCredentialScreen } from "../../src/claude/session/startup-denylist.ts";
import { redactedSignInScreenText } from "../../src/core/activity/startup.ts";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { backstopMs, loginMethod, paste, start, unknown } from "./backstop-harness.ts";
import { ready } from "./login-helpers.ts";

/** A key that does not start with `sk-`, which the `sk-` rule leaves whole. */
const key = "azk-elwood-fake-0123456789abcdef";
/** The capture's masked key replaced by `key`: with its footer, a recognized dialog. */
const apiKeyDialog = capturedFrame("claude-2.1.339/startup/api-key-100")
  .trimEnd()
  .replace("sk-ant-...KEFAKE-elwoodcapture", key);
/** The same question without its dialog footer, which only the denylist holds. */
const apiKeyQuestion = apiKeyDialog.replace("Enter to confirm · Esc to cancel", "");
const reported = (activities: readonly { kind: string; label?: string; text?: string }[]) =>
  activities.flatMap(({ kind, label, text }) =>
    kind === "unrecognized_startup" ? [[label, text]] : [],
  );

test("the edited API key question carries the test key", () => {
  expect(apiKeyQuestion).toContain(key);
});

test.each([
  ["API key question without its dialog footer", apiKeyQuestion],
  ["login method choice", loginMethod],
])("C-ATTN-06 C-ATTN-11 Claude's %s is reported without its text", async (_, screen) => {
  const { activities, paint } = await start();
  await paint(screen);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(reported(activities)).toEqual([
    ["initial_ready_deadline", redactedSignInScreenText],
    ["initial_ready_backstop", redactedSignInScreenText],
  ]);
  expect(JSON.stringify(activities)).not.toContain(key);
});

test("C-ATTN-06 a screen after Claude's recognized API key dialog is reported without its text", async () => {
  const { activities, paint } = await start();
  await paint(apiKeyDialog);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(reported(activities)).toEqual([]);
  await paint(unknown);
  await vi.advanceTimersByTimeAsync(13_000);
  expect(reported(activities)).toEqual([
    ["initial_ready_deadline", redactedSignInScreenText],
    ["initial_ready_backstop", redactedSignInScreenText],
  ]);
  expect(JSON.stringify(activities)).not.toContain(key);
});

const authorization = capturedFrame("claude-2.1.346/login/authorization-code-64").trimEnd();
const pasteCode = "Paste code here if prompted";
const cols = 200;

test("C-ATTN-06 a plain authorization excerpt is recognized without terminal geometry", () => {
  expect(matchesClaudeCredentialScreen(authorization)).toBe(true);
  expect(matchesClaudeCredentialScreen("Authorization pending")).toBe(false);
});

test.each([
  { label: pasteCode, screen: authorization, split: 3, location: "inside a word" },
  { label: pasteCode, screen: authorization, split: 6, location: "after a space" },
  { label: "Select login method:", screen: loginMethod, split: 3, location: "inside a word" },
] as const)("C-ATTN-06 $label soft-wrapped $location redacts startup reports", async ({
  label,
  screen,
  split,
}) => {
  const h = await start({ initialSize: { cols, rows: 45 } });
  const wrapped = " ".repeat(cols - split) + label;
  const pending = h.session.sendMessage("after credentials");
  void pending.catch(() => undefined);
  expect(screen).toContain(label);
  await h.paint(screen.replace(new RegExp(`^.*${label}`, "m"), wrapped));
  const buffer = h.session.terminal.xterm.buffer.active;
  const continuation = h.session.terminal
    .snapshot()
    .lines.findIndex((line) => line.startsWith(label.slice(split)));
  expect(continuation).toBeGreaterThan(0);
  expect(buffer.getLine(buffer.baseY + continuation)?.isWrapped).toBe(true);
  await vi.advanceTimersByTimeAsync(backstopMs + 1);
  expect(h.writes()).toEqual([]);
  expect(reported(h.activities)).toEqual([
    ["initial_ready_deadline", redactedSignInScreenText],
    ["initial_ready_backstop", redactedSignInScreenText],
  ]);
  await h.draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  await pending;
  expect(h.writes()).toEqual([paste("after credentials"), "\r"]);
});

test("C-ATTN-06 an explicit newline does not join fragments of a credential label", async () => {
  const h = await start({ initialSize: { cols, rows: 45 } });
  await h.paint(`${" ".repeat(cols - 3)}Pas\nte code here if prompted`);
  const buffer = h.session.terminal.xterm.buffer.active;
  expect(buffer.getLine(buffer.baseY + 1)?.isWrapped).toBe(false);
  await vi.advanceTimersByTimeAsync(backstopMs + 1);
  expect(reported(h.activities)).toHaveLength(2);
  expect(reported(h.activities).every(([, text]) => text !== redactedSignInScreenText)).toBe(true);
});

test("C-ATTN-14 InstructionsLoaded stays held on a soft-wrapped login choice", async () => {
  const h = await start({ initialSize: { cols, rows: 45 } });
  const pending = h.session.sendMessage("after login");
  void pending.catch(() => undefined);
  const prefix = " ".repeat(cols - 3);
  await h.paint(`${prefix}Sel\nect login method:`);
  const hardBreak = h.session.terminal.snapshot().text;
  await h.paint(`${prefix}Select login method:`);
  expect(h.session.terminal.snapshot().text).toBe(hardBreak);
  const buffer = h.session.terminal.xterm.buffer.active;
  expect(buffer.getLine(buffer.baseY + 1)?.isWrapped).toBe(true);
  await ready(h.session.cwd, h.session);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.statuses).not.toContain("ready");
  expect(h.writes()).toEqual([]);
  await h.draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  await pending;
  expect(h.statuses).toContain("ready");
  expect(h.writes()).toEqual([paste("after login"), "\r"]);
});

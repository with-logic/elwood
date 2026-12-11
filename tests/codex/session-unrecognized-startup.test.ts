/**
 * A Codex startup screen Elwood does not recognize blocks the session from the readiness
 * deadline, reported with its screen text, or with `[REDACTED: start showed a sign-in screen]` once the start
 * has shown a sign-in screen, until a verified composer (PRD §5.4, C-ATTN-06, C-ATTN-11).
 */
import { expect, test, vi } from "vitest";
import { redactedSignInScreenText } from "../../src/core/activity/startup.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import {
  boot as bootComposer,
  signIn,
  start as startSession,
  unmatchedSignIn,
} from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";

const signInRedrawn = signIn.replace("Welcome to Codex", "Welcome  to Codex");
/** Codex 0.172.0's header over its logo, drawn before its boot composer. */
const bootHeaderFrame = capturedFrame("codex-0.172.0/update/start-boot-partial").trimEnd();
const working = "• Working (3s • esc to interrupt)\n› ";
const start = () => startSession({ readinessBackstopMs: 60_000 });

test("C-ATTN-11 Codex's sign-in screen blocks at the readiness deadline until a verified composer", async () => {
  const { session, statuses, activities, paint, reports } = await start();
  const sent = session.sendMessage("held behind the sign-in screen");
  void sent.catch(() => {});
  await paint(tty(signIn));
  await vi.advanceTimersByTimeAsync(9_999);
  expect(statuses).toEqual([]);
  expect(reports()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(statuses).toEqual(["blocked"]);
  expect(reports()).toEqual([
    "attention codex-unrecognized-startup",
    "unrecognized_startup initial_ready_deadline",
  ]);
  expect(activities.find(({ kind }) => kind === "unrecognized_startup")).toEqual({
    elwoodSessionId: session.elwoodSessionId,
    agent: "codex",
    source: "terminal",
    kind: "unrecognized_startup",
    label: "initial_ready_deadline",
    // A sign-in screen can show a credential in any format, so its text is never sent.
    text: redactedSignInScreenText,
  });
  // Raw caller input answers the screen; nothing else is written to it.
  await session.sendKeys("3");
  expect(ptys[0]!.writes).toEqual(["3"]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(500);
  await sent;
  expect(statuses.slice(0, 2)).toEqual(["blocked", "ready"]);
  expect(ptys[0]!.writes).toEqual([
    "3",
    "\u001b[200~held behind the sign-in screen\u001b[201~",
    "\r",
  ]);
});

test("C-ATTN-15 C-ATTN-11 an animated screen reports once, and a screen after a recognized frame again", async () => {
  const { session, statuses, warnings, paint, reports } = await start();
  const expected = {
    code: "screen_unrecognized",
    check: "startup_composer",
    agent: "codex",
    elwoodSessionId: session.elwoodSessionId,
    message: "Elwood could not recognize the configured composer or a known startup dialog.",
    raw: "screen_unrecognized",
    severity: "warning",
    source: "terminal",
  };
  await paint(tty(signIn));
  await vi.advanceTimersByTimeAsync(9_999);
  expect(warnings).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await paint(tty(signInRedrawn));
  expect(warnings).toEqual([expected]);
  expect(reports()).toEqual([
    "attention codex-unrecognized-startup",
    "unrecognized_startup initial_ready_deadline",
  ]);
  // Codex's boot composer is its own startup screen: it ends the run, not the block.
  await paint(codexTty(bootComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(statuses).toEqual(["blocked"]);
  await paint(tty(signIn));
  expect(reports()).toEqual([
    "attention codex-unrecognized-startup",
    "unrecognized_startup initial_ready_deadline",
    "unrecognized_startup initial_ready_deadline",
  ]);
  expect(statuses).toEqual(["blocked"]);
  expect(warnings).toEqual([expected, expected]);
});

test("C-ATTN-11 a recognized dialog keeps the session blocked under its own label", async () => {
  const { statuses, paint, reports } = await start();
  await paint(tty(signIn));
  await vi.advanceTimersByTimeAsync(10_000);
  // An update offer without a safe choice blocks for the human (C-CODEX-12).
  await paint("Update available! 0.167.2 -> 0.169.0\r\n1. Update now");
  expect(statuses).toEqual(["blocked"]);
  expect(reports().at(-1)).toBe("attention codex-update-prompt");
  expect(ptys[0]!.writes).toEqual([]);
});

test("C-ATTN-11 a recognized dialog uses its own label during synchronized output", async () => {
  const { statuses, paint, reports } = await start();
  await paint(tty(signIn));
  await vi.advanceTimersByTimeAsync(10_000);
  const approval = "Allow command?\r\nPress enter to confirm or esc to cancel";
  await paint(`\u001b[?2026h${approval}`);
  expect(statuses).toEqual(["blocked"]);
  expect(reports().at(-1)).toBe("attention codex-approval-dialog");
  await paint("\r\n");
  await paint(approval);
  ptys[0]!.emitData("\u001b[?2026l");
  await vi.advanceTimersByTimeAsync(100);
  expect(reports().slice(2)).toEqual(["attention codex-approval-dialog"]);
});

test("C-ATTN-11 work on screen clears the block to running", async () => {
  const { statuses, paint } = await start();
  await paint(tty(signIn));
  await vi.advanceTimersByTimeAsync(10_000);
  await paint(codexTty(working));
  expect(statuses).toEqual(["blocked", "running"]);
});

test("C-ATTN-11 Codex's header drawn alone while it loads is no unrecognized screen", async () => {
  const { statuses, paint, reports } = await start();
  await paint(tty(bootHeaderFrame));
  await vi.advanceTimersByTimeAsync(12_000);
  expect(statuses).toEqual([]);
  expect(reports()).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(500);
  expect(statuses).toEqual(["ready"]);
});

test("C-ATTN-11 a resize before the deadline that Codex does not repaint still blocks on time", async () => {
  const { session, statuses, activities, paint } = await start();
  await paint(tty(unmatchedSignIn));
  await vi.advanceTimersByTimeAsync(5_000);
  await session.resize({ cols: 40, rows: 30 });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(statuses).toEqual(["blocked"]);
  // The report holds the screen as the resize reflowed it.
  const reflowed = session.terminal.snapshot().text.trimEnd();
  expect(reflowed).not.toBe(unmatchedSignIn);
  expect(activities.find(({ kind }) => kind === "unrecognized_startup")).toMatchObject({
    label: "initial_ready_deadline",
    text: reflowed,
  });
});

test("C-ATTN-11 a status listener that throws on the block does not stop the report", async () => {
  const { session, statuses, reports, paint } = await start();
  session.on("status", () => {
    throw new Error("host listener failed");
  });
  await paint(tty(signIn));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(statuses).toEqual(["blocked"]);
  expect(reports()).toContain("unrecognized_startup initial_ready_deadline");
});

test("C-ATTN-11 after the first readiness no screen is an unrecognized startup screen", async () => {
  const { statuses, paint, reports } = await start();
  // The deadline passes on the boot composer, so readiness comes after it.
  await paint(codexTty(bootComposer));
  await vi.advanceTimersByTimeAsync(10_000);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(500);
  expect(statuses).toEqual(["ready"]);
  await paint(tty(signIn));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(statuses).toEqual(["ready"]);
  expect(reports()).toEqual([]);
});

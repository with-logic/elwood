/**
 * From the readiness backstop, a Codex session releases held input onto a screen Elwood does
 * not recognize, unless a recognized dialog or a startup-denylist screen is on it, and onto its
 * boot composer only once its 60-second late gate passes. A launch that never marks its
 * handoff keeps the release off, and Codex's configured composer still makes it ready (PRD
 * §4.2, §5.3, §5.4, C-API-76, C-PTY-10).
 */
import { expect, test, vi } from "vitest";
import { redactedSignInScreenText } from "../../src/core/activity/startup.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { startupScreenReports } from "../helpers/backstop-session.ts";
import { boot, folderAccess, paste, signIn, start, unknown } from "./backstop-harness.ts";

test("C-API-76 Codex's boot composer takes held input only once its 60-second late gate passes", async () => {
  const { session, statuses, warnings, paint, writes } = await start();
  const sent = session.sendMessage("held on a composer a trust gate can still replace");
  await paint(codexTty(boot));
  await vi.advanceTimersByTimeAsync(59_900);
  expect(writes()).toEqual([]);
  expect(statuses).toEqual([]);
  expect(warnings.map(({ message }) => message)).toEqual([
    "No configured Codex composer was recognized within 20 seconds of the first frame. From now on, held input goes to the first screen without a hold once visible text has followed the launch's handoff marker; a launch without the marker keeps this release off, though a configured composer or readiness hook still makes the session ready. It never goes to a startup-denylist screen. Raw input (sendKeys, terminal.sendInput or xterm.input) or an answerDialog call before the release moves it to one full backstop after the last of them.",
  ]);
  await vi.advanceTimersByTimeAsync(1_100);
  await sent;
  expect(statuses).toEqual(["ready", "running"]);
  expect(writes()).toEqual([paste("held on a composer a trust gate can still replace"), "\r"]);
});

test("C-API-76 the backstop ends an unrecognized startup screen's block and sends onto it", async () => {
  const { session, statuses, activities, paint, reports, writes } = await start();
  const sent = session.sendPrompt("typed into an unknown screen");
  void sent.catch(() => {});
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(statuses).toEqual(["blocked"]);
  await vi.advanceTimersByTimeAsync(11_100);
  await sent;
  expect(statuses).toEqual(["blocked", "ready", "running"]);
  expect(writes()).toEqual([paste("typed into an unknown screen"), "\r"]);
  expect(startupScreenReports(activities)).toEqual([
    "initial_ready_deadline",
    "initial_ready_backstop",
  ]);
  // The released screen ended the attention episode: a later dialog raises a new one.
  const before = reports().length;
  await paint(folderAccess);
  await vi.advanceTimersByTimeAsync(500);
  expect(session.status).toBe("blocked");
  expect(reports().slice(before)).toEqual([expect.stringMatching(/^attention codex-/)]);
});

test("C-E2E-31 C-API-76 Codex reports the recorded sign-in screen and holds input past both deadlines", async () => {
  const { session, statuses, warnings, activities, paint, writes } = await start({
    autotrust: true,
    readinessBackstopMs: 15_000,
  });
  const sent = session.sendMessage("never typed into sign-in");
  const settled = vi.fn();
  void sent.then(settled, settled);
  await paint(tty(signIn));
  await vi.advanceTimersByTimeAsync(9_999);
  expect(statuses).toEqual([]);
  expect(warnings).toEqual([]);
  expect(writes()).toEqual([]);

  await vi.advanceTimersByTimeAsync(1);
  expect(statuses).toEqual(["blocked"]);
  expect(
    activities.filter((event) => event.kind === "attention").map((event) => event.label),
  ).toEqual(["codex-unrecognized-startup"]);
  expect(warnings).toEqual([
    expect.objectContaining({ code: "screen_unrecognized", check: "startup_composer" }),
  ]);
  const reports = () =>
    activities
      .filter((event) => event.kind === "unrecognized_startup")
      .map((event) => [event.label, event.text === redactedSignInScreenText]);
  expect(reports()).toEqual([["initial_ready_deadline", true]]);
  expect(settled).not.toHaveBeenCalled();
  expect(writes()).toEqual([]);

  // Codex repaints its logo while the native sign-in menu remains open.
  await paint(tty(signIn));
  await vi.advanceTimersByTimeAsync(4_999);
  expect(warnings).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(warnings.slice(1)).toEqual([
    expect.objectContaining({
      code: "initial_ready_backstop",
      message: expect.stringContaining("within 15 seconds of the first frame"),
    }),
  ]);
  expect(reports()).toEqual([
    ["initial_ready_deadline", true],
    ["initial_ready_backstop", true],
  ]);
  // Cross even the 60-second late gate before checking the queue and all writes.
  await vi.advanceTimersByTimeAsync(50_000);
  expect(session.terminal.snapshot().text.includes("Sign in with ChatGPT")).toBe(true);
  expect(statuses).toEqual(["blocked"]);
  expect(settled).not.toHaveBeenCalled();
  expect(writes()).toEqual([]);
  // A person answers sign-in in the terminal; the next screen is not refused.
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(statuses).toEqual(["blocked", "ready", "running"]);
  expect(writes()).toEqual([paste("never typed into sign-in"), "\r"]);
});

test("C-API-76 C-TRUST-01 a trust prompt at the backstop holds input until a verified composer", async () => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage("not an answer to Folder access");
  await paint(folderAccess);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(session.status).toBe("blocked");
  expect(writes()).toEqual([]);
  // The trust prompt's input hold outlasts it until a verified composer (C-TRUST-01).
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(session.status).toBe("blocked");
  expect(writes()).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([paste("not an answer to Folder access"), "\r"]);
});

test.each([
  ["a blank screen", ""],
  ["an open synchronized update", "\u001b[?2026hIncomplete startup repaint"],
])("C-API-76 %s at the backstop releases nothing until a completed screen", async (_, frame) => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage("waits for a completed screen");
  await paint(frame);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(writes()).toEqual([]);
  await paint(`\u001b[?2026l${tty(unknown)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([paste("waits for a completed screen"), "\r"]);
});

test("C-API-76 with its configured composer hidden, Codex's composer is unrecognized and takes input at the backstop", async () => {
  setConfiguredComposerHiddenForTests(true);
  const { session, statuses, paint, writes } = await start();
  const sent = session.sendMessage("held on a composer the gate cannot see");
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(19_900);
  expect(statuses).toEqual(["blocked"]);
  expect(writes()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1_100);
  await sent;
  expect(statuses).toEqual(["blocked", "ready", "running"]);
  expect(writes()).toEqual([paste("held on a composer the gate cannot see"), "\r"]);
});

test.each([
  ["an update offer", "Codex 9.0 is here\n\n  [ Update now ]    [ Later ]"],
  ["a trust prompt", "This folder is new to Codex\n\n  [ Trust and continue ]    [ Quit ]"],
])("C-API-76 %s Elwood cannot parse stays off the release by its text", async (_, frame) => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage("never an answer");
  await paint(tty(frame));
  await vi.advanceTimersByTimeAsync(40_000);
  expect(session.status).toBe("blocked");
  expect(writes()).toEqual([]);
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([paste("never an answer"), "\r"]);
});

test("C-PTY-10 C-API-76 a Codex launch that never marks its handoff keeps the release off, and its composer still readies it", async () => {
  const { session, statuses, paintStartupFile, writes } = await start();
  const sent = session.sendMessage("hello");
  // The launch shell had no terminal to write its marker on, so none of its output is marked.
  await paintStartupFile(`\u001b[2J\u001b[H${tty(unknown)}`);
  await vi.advanceTimersByTimeAsync(25_000);
  expect(statuses).toEqual(["blocked"]);
  expect(writes()).toEqual([]);
  await paintStartupFile(`\u001b[2J\u001b[H${codexTty(codexComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(statuses).toContain("ready");
  expect(writes()).toEqual([paste("hello"), "\r"]);
});

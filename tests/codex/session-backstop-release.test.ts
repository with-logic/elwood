/** Codex keeps startup writes held until a configured composer paints (C-API-76). */
import { expect, test, vi } from "vitest";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { startupScreenReports } from "../helpers/backstop-session.ts";
import { boot, folderAccess, paste, start, unknown } from "./backstop-harness.ts";

test("C-API-76 Codex's boot composer stays held when the late gate passes", async () => {
  const { session, statuses, warnings, paint, writes } = await start();
  const sent = session.sendMessage("held on a composer a trust gate can still replace");
  await paint(codexTty(boot));
  await vi.advanceTimersByTimeAsync(59_900);
  expect(writes()).toEqual([]);
  expect(statuses).toEqual([]);
  expect(warnings.map(({ message }) => message)).toEqual([
    expect.stringContaining("No configured Codex composer was recognized within 20 seconds"),
  ]);
  await vi.advanceTimersByTimeAsync(1_100);
  expect(writes()).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(statuses).toEqual(["ready", "running"]);
  expect(writes()).toEqual([paste("held on a composer a trust gate can still replace"), "\r"]);
});

test("C-API-76 the backstop reports an unrecognized startup screen and keeps the hold", async () => {
  const { session, statuses, activities, paint, reports, writes } = await start();
  const sent = session.sendPrompt("typed into an unknown screen");
  void sent.catch(() => {});
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(statuses).toEqual(["blocked"]);
  await vi.advanceTimersByTimeAsync(11_100);
  expect(statuses).toEqual(["blocked"]);
  expect(writes()).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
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
  expect(writes()).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([paste("waits for a completed screen"), "\r"]);
});

test("C-API-76 with its configured composer hidden, Codex keeps the input held past the backstop", async () => {
  setConfiguredComposerHiddenForTests(true);
  const { session, statuses, paint, writes } = await start();
  const sent = session.sendMessage("held on a composer the gate cannot see");
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(19_900);
  expect(statuses).toEqual(["blocked"]);
  expect(writes()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1_100);
  expect(writes()).toEqual([]);
  setConfiguredComposerHiddenForTests(false);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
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
  await paint(codexTty(codexComposer));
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

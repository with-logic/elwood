/**
 * A prompt a login shell's startup file draws, before the launch shell hands off to the CLI,
 * takes none of the input the readiness backstop releases, on either adapter, even after writing
 * the marker's OSC with another nonce, or with only control sequences after the marker; the
 * CLI's first screen painted after the handoff does, and
 * Codex's boot composer only 60 seconds after it (PRD §4.2, §5.3, C-PTY-10, C-API-76).
 */
import { describe, expect, test, vi } from "vitest";
import { createLaunchHandoff } from "../../src/pty/launch-handoff.ts";
import * as claude from "../claude/backstop-harness.ts";
import * as codex from "../codex/backstop-harness.ts";
import { claudeComposer, claudeTty, codexComposer, codexTty } from "../fixtures/trust-composer.ts";

const prompt = "Run the nightly cleanup before this shell starts? [y/N] ";
/** The marker's OSC with a nonce that is not the launch's, as a startup file could write it. */
const forged = createLaunchHandoff().marker;

describe.each([
  ["Claude", claude, claudeTty(claudeComposer)],
  ["Codex", codex, codexTty(codexComposer)],
] as const)("C-PTY-10 C-API-76 %s", (_, harness, composer) => {
  test("a startup file's prompt at the backstop takes nothing; the CLI's screen after it does", async () => {
    const { session, statuses, paint, paintStartupFile, writes } = await harness.start({
      initialSize: { cols: 200, rows: 40 },
    });
    const sent = session.sendMessage("hello");
    await paintStartupFile(prompt);
    // Well past the backstop, and past the default one too.
    await vi.advanceTimersByTimeAsync(90_000);
    expect(statuses).toEqual(["blocked"]);
    expect(writes()).toEqual([]);
    await paint(composer);
    await vi.advanceTimersByTimeAsync(1_000);
    await sent;
    expect(statuses).toEqual(["blocked", "ready", "running"]);
    expect(writes()).toEqual([harness.paste("hello"), "\r"]);
  });

  test("control sequences alone after the marker leave the startup file's prompt holding the input", async () => {
    const { session, statuses, paint, paintStartupFile, draw, writes } = await harness.start({
      initialSize: { cols: 200, rows: 40 },
    });
    const sent = session.sendMessage("hello");
    await paintStartupFile(prompt);
    // The CLI hides the cursor and turns on bracketed paste before it paints anything.
    await draw("\u001b[?25l\u001b[?2004h");
    await vi.advanceTimersByTimeAsync(90_000);
    expect(statuses).toEqual(["blocked"]);
    expect(writes()).toEqual([]);
    await paint(composer);
    await vi.advanceTimersByTimeAsync(1_000);
    await sent;
    expect(writes()).toEqual([harness.paste("hello"), "\r"]);
  });

  test("a startup file that writes the marker's OSC with another nonce first still takes nothing", async () => {
    const { session, statuses, paintStartupFile, writes } = await harness.start({
      initialSize: { cols: 200, rows: 40 },
    });
    void session.sendMessage("hello").catch(() => {});
    await paintStartupFile(`${forged}${prompt}`);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(statuses).toEqual(["blocked"]);
    expect(writes()).toEqual([]);
  });
});

test("C-API-76 C-PTY-10 Codex's boot composer after a slow login profile needs the configured footer", async () => {
  const { session, paint, paintStartupFile, writes } = await codex.start({
    readinessBackstopMs: 60_000,
  });
  const sent = session.sendMessage("hello");
  await paintStartupFile(prompt);
  // The profile ran for 40 seconds; Codex then drew its boot composer, which a late trust
  // prompt can follow.
  await vi.advanceTimersByTimeAsync(40_000);
  await paint(codexTty(codex.boot));
  await vi.advanceTimersByTimeAsync(59_900);
  expect(writes()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1_100);
  expect(writes()).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([codex.paste("hello"), "\r"]);
});

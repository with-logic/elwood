/**
 * A prompt a login shell's startup file draws, before the launch shell hands off to the CLI,
 * takes none of the input the readiness backstop releases, on either adapter; the CLI's first
 * screen after the handoff does (PRD §4.2, §5.3, C-PTY-10, C-API-76).
 */
import { describe, expect, test, vi } from "vitest";
import * as claude from "../claude/backstop-harness.ts";
import * as codex from "../codex/backstop-harness.ts";

const prompt = "Run the nightly cleanup before this shell starts? [y/N] ";

describe.each([
  ["Claude", claude],
  ["Codex", codex],
] as const)("C-PTY-10 C-API-76 %s", (_, harness) => {
  test("a startup file's prompt at the backstop takes nothing; the CLI's screen after it does", async () => {
    const { session, statuses, paint, paintStartupFile, writes } = await harness.start();
    const sent = session.sendMessage("hello");
    await paintStartupFile(prompt);
    // Well past the backstop, and past the default one too.
    await vi.advanceTimersByTimeAsync(90_000);
    expect(statuses).toEqual(["blocked"]);
    expect(writes()).toEqual([]);
    await paint(harness.unknown);
    await vi.advanceTimersByTimeAsync(1_000);
    await sent;
    expect(statuses).toEqual(["blocked", "ready", "running"]);
    expect(writes()).toEqual([harness.paste("hello"), "\r"]);
  });
});

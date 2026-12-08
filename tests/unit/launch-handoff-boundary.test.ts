/**
 * The launch's handoff marker never reaches a session's consumers: its PTY's output, with the
 * marker the launch shell wrote before the CLI's first output, reaches `terminal:data` and the
 * rendered terminal without it, on either adapter (PRD §4.2, C-PTY-10).
 */
import { afterEach, expect, test } from "vitest";
import { startClaude, startCodex } from "../../src/index.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";

/** What this test reads of either adapter's session. */
type ObservedSession = {
  readonly terminal: { settled(): Promise<void>; snapshot(): { readonly text: string } };
  on(event: "terminal:data", handler: (event: { readonly data: string }) => void): unknown;
  teardown(): Promise<void>;
};

afterEach(async () => {
  await claude.resetFakes();
  await codex.resetFakes();
});

test.each([
  ["Claude", claude, () => startClaude({ cwd: claude.tempDir() })],
  ["Codex", codex, () => startCodex({ cwd: codex.tempDir() })],
] as const)("C-PTY-10 %s's terminal and terminal:data never carry the marker", async (_, fakes, start) => {
  fakes.installFakes();
  const session: ObservedSession = await start();
  const data: string[] = [];
  session.on("terminal:data", (event) => data.push(event.data));
  fakes.ptys[0]!.emitStartupFileOutput("from the startup files\r\n");
  fakes.ptys[0]!.emitData("the CLI");
  await session.terminal.settled();
  expect(data.join("")).toBe("from the startup files\r\nthe CLI");
  expect(session.terminal.snapshot().text).toContain("the CLI");
  expect(session.terminal.snapshot().text).not.toMatch(/7766|elwood-launch/);
  await session.teardown();
});

/**
 * The launch's handoff marker and credential records never reach a session's consumers: its
 * PTY's output, with the records and marker the launch shell wrote before the CLI's first
 * output, reaches `terminal:data` without them, on either adapter, and the terminal draws only
 * the output around them (PRD §4.2, C-PTY-10).
 */
import { afterEach, expect, test } from "vitest";
import { type ElwoodAgentSession, startClaude, startCodex } from "../../src/index.ts";
import { registeredLaunchMarking } from "../../src/pty/launch-handoff.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";
import { queueLaunchCredentialRecords } from "../helpers/launch-handoff.ts";

afterEach(async () => {
  await claude.resetFakes();
  await codex.resetFakes();
});

test.each([
  ["Claude", claude, () => startClaude({ cwd: claude.tempDir() })],
  ["Codex", codex, () => startCodex({ cwd: codex.tempDir() })],
] as const)("C-PTY-10 %s's terminal:data never carries the marker or records", async (_, fakes, start) => {
  fakes.installFakes();
  const session: ElwoodAgentSession = await start();
  const pty = fakes.ptys[0]!;
  const raw: string[] = [];
  pty.onData((data) => raw.push(data));
  const data: string[] = [];
  session.on("terminal:data", (event) => data.push(event.data));
  queueLaunchCredentialRecords(pty, ["azk-elwood-fake-0123456789abcdef"]);
  pty.emitStartupFileOutput("from the startup files\r\n");
  pty.emitData("the CLI");
  await session.terminal.settled();
  // The PTY wrote the launch's records and marker, and no consumer saw them.
  const marking = registeredLaunchMarking(pty);
  expect(raw.join("")).toContain(`${marking?.credentialHead}32;`);
  expect(raw.join("")).toContain(`${marking?.credentialHead}count;1\u0007${marking?.marker}`);
  expect(data.join("")).toBe("from the startup files\r\nthe CLI");
  expect(session.terminal.snapshot().text).toContain("the CLI");
  await session.teardown();
});

/**
 * Unit coverage for the login shell fallback when the OS reports no shell.
 * Covers PRD §4.2.
 */

import { describe, expect, test, vi } from "vitest";
import { launchHandoffScript } from "../../src/pty/launch-handoff.ts";
import { probeCommandStartLine, probeExec } from "../../src/runtime/probe/start.ts";
import { loginShellCommand, probeShellCommand, probeShellStatus } from "../../src/runtime/shell.ts";

const os = vi.hoisted(() => ({ userInfo: vi.fn() }));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  os.userInfo.mockImplementation(() => ({ ...actual.userInfo(), shell: null }));
  return { ...actual, userInfo: os.userInfo };
});

describe("user shell", () => {
  test("falls back to /bin/zsh when the platform reports no shell", async () => {
    // A module the setup file loads may import shell.ts before this file's mock applies, as the
    // probe runner once did, so take a fresh copy that reads the mocked `userInfo`.
    vi.resetModules();
    const shell = await import("../../src/runtime/shell.ts");
    expect(shell.userShell()).toBe("/bin/zsh");
    expect(os.userInfo).toHaveBeenCalled();
    expect(shell.loginShellCommand("codex")).toEqual([
      "-l",
      "-i",
      "-c",
      `${launchHandoffScript}codex`,
    ]);
  });

  test("C-PTY-08 the agent PTY and probes use the same interactive login shell", () => {
    expect(loginShellCommand("claude")).toEqual(["-l", "-i", "-c", `${launchHandoffScript}claude`]);
    // Same shell and flags; the probe writes its start line on descriptor 3, or on stdout if
    // the shell already closed descriptor 3, closes it, then runs the command (C-PERF-05).
    const line = probeCommandStartLine;
    expect(probeShellCommand("claude --version")).toEqual([
      "-l",
      "-i",
      "-c",
      `{ echo ${line} >&3; } 2>/dev/null || echo ${line}; unset -f command_not_found_handler command_not_found_handle 2>/dev/null || :; exec 3>&-; ${probeExec("claude --version")}`,
    ]);
    // A lookup answered by its status alone discards its output.
    expect(probeShellStatus("command -v claude")).toEqual([
      "-l",
      "-i",
      "-c",
      `{ echo ${line} >&3; } 2>/dev/null || echo ${line}; unset -f command_not_found_handler command_not_found_handle 2>/dev/null || :; exec 3>&-; command -v claude >/dev/null 2>&1`,
    ]);
  });
});

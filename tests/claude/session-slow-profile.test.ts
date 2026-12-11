/** C-PERF-05 a real login profile can outlast the version probe command budget at session start. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeSession } from "../../src/index.ts";
import { runProbe, setProbeTimeoutsForTests } from "../../src/runtime/probe/index.ts";
import { setCommandRunnerForTests } from "../../src/runtime/seams.ts";
import * as shell from "../../src/runtime/shell.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetFakes();
});

test.skipIf(!existsSync("/bin/zsh"))(
  "C-PERF-05 Claude session starts after a slow zsh profile and its own version command",
  async () => {
    installFakes();
    const cwd = tempDir();
    const profile = tempDir();
    const bin = tempDir();
    const probeArguments = join(profile, "probe-arguments");
    writeFileSync(
      join(bin, "claude"),
      `#!/bin/sh\nprintf '%s\\n' "$@" > ${shell.shellQuote(probeArguments)}\necho '2.1.341 (Claude Code)'\n`,
      { mode: 0o700 },
    );
    writeFileSync(
      join(profile, ".zshrc"),
      `/bin/sleep 1\nexport PATH=${shell.shellQuote(bin)}:/usr/bin:/bin\n`,
    );
    vi.stubEnv("ZDOTDIR", profile);
    vi.spyOn(shell, "userShell").mockReturnValue("/bin/zsh");
    setCommandRunnerForTests(runProbe);
    setProbeTimeoutsForTests({ commandMs: 500, launchMs: 10_000 });
    const session = new ClaudeSession({
      cwd,
      permissionMode: "bypassPermissions",
      autotrust: true,
    });
    try {
      await session.start();
      expect(readFileSync(probeArguments, "utf8")).toBe("--version\n");
      expect(ptys).toHaveLength(1);
    } finally {
      await session.teardown();
    }
  },
);

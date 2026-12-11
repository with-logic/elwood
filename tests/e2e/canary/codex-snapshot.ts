/** Hold Codex's native noninteractive snapshot shell through teardown (C-LIFE-10). */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { shellQuote } from "../../../src/runtime/shell.ts";
import { ownerLiveness, processIdentity } from "../scratch-ownership/owner-identity.ts";
import { waitFor } from "../wait-for.ts";

export function installSnapshotProfile(cwd: string) {
  const zdotdir = join(cwd, "snapshot-profile");
  mkdirSync(zdotdir);
  const marker = join(zdotdir, "detached-snapshot");
  const profile = join(zdotdir, ".zshrc");
  // Only one noninteractive group leader claims the marker. zselect waits in the
  // shell itself and the two-minute cap releases it even if the worker crashes.
  writeFileSync(
    profile,
    [
      "if [[ ! -o interactive ]] && zmodload zsh/zselect; then",
      '  pgid=$(/bin/ps -o pgid= -p "$$")',
      `  if (( pgid == $$ && PPID > 1 )) && (set -C; print -r -- "$$" > ${shellQuote(marker)}) 2>/dev/null; then`,
      `    repeat 240; do [[ -f ${shellQuote(profile)} ]] || break; zselect -t 50 || true; done`,
      "  fi",
      "fi",
      "",
    ].join("\n"),
  );

  return {
    zdotdir,
    release: () => rmSync(profile, { force: true }),
    async verifyShutdown(teardown: () => Promise<void>) {
      const shell = await waitFor(
        () => {
          if (!existsSync(marker)) return undefined;
          const pid = Number(readFileSync(marker, "utf8"));
          if (!Number.isSafeInteger(pid) || pid <= 1) return undefined;
          const observed = processIdentity(pid);
          if (!observed || observed.stat.startsWith("Z")) return undefined;
          return { pid, startTime: observed.startTime };
        },
        "live noninteractive snapshot in its own group",
        30_000,
      );
      await teardown();
      await waitFor(
        () => ownerLiveness(shell.pid, shell.startTime) === "gone",
        "session teardown to reap its snapshot shell",
        3_000,
      );
    },
  };
}

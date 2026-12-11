/** C-PTY-08/10 launch the exact Codex file chosen by the shell's PATH. */
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { canonicalCodexHandoff } from "../../src/codex/executable.ts";
import { createLaunchHandoff } from "../../src/pty/launch-handoff.ts";
import { tempDirForUnit } from "./helpers.ts";

test("the clean handoff follows a Codex symlink chain and preserves arguments", () => {
  const root = tempDirForUnit();
  const bin = join(root, "headless launcher");
  mkdirSync(bin);
  const native = join(root, "installed Codex");
  writeFileSync(native, '#!/bin/sh\nprintf "%s\\n" "$0" "$@"\n', { mode: 0o700 });
  symlinkSync(native, join(root, "indirect"));
  symlinkSync("../indirect", join(bin, "codex"));
  const script = createLaunchHandoff().exec("codex 'a b'", canonicalCodexHandoff);
  const result = spawnSync("/bin/sh", ["-c", script], {
    cwd: root,
    env: { PATH: bin },
    encoding: "utf8",
  });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(`${realpathSync.native(native)}\na b\n`);
});

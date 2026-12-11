/** Exercise the private PTY group supervisor with a shell stand-in (C-E2E-23). */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node-pty";
import { afterEach, expect, test } from "vitest";

const supervisor = fileURLToPath(
  new URL("../../../e2e/canary/claude-crash-group.ts", import.meta.url),
);
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

function fixture(script: string) {
  const root = mkdtempSync(join(tmpdir(), "elwood-crash-group-"));
  roots.push(root);
  const binary = join(root, "stand-in");
  const config = join(root, "config");
  const observed = join(root, "observed");
  writeFileSync(binary, `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  writeFileSync(config, '{"fullscreenBootPending":{"stale":{}}}');
  return { root, observed, args: [supervisor, binary, config, observed] };
}

test("crashes its own PTY group only after the specific child has written a launch record", async () => {
  const { root, args, observed } = fixture(
    `echo "$$" > child.pid\nprintf '{"fullscreenBootPending":{"%s":{}}}' "$$" > ready\nmv ready config\nexec sleep 4`,
  );
  const pty = spawn(process.execPath, args, { cwd: root });
  const status = await new Promise<{ signal?: number }>((resolve) => pty.onExit(resolve));
  expect(status.signal).toBe(constants.signals.SIGKILL);
  expect(readFileSync(observed, "utf8")).toBe(
    readFileSync(join(root, "child.pid"), "utf8").trimEnd(),
  );
});

test("an early exit and a stale record cannot satisfy the group proof", async () => {
  const { root, args, observed } = fixture("exit 0");
  const pty = spawn(process.execPath, args, { cwd: root });
  const status = await new Promise<{ signal?: number }>((resolve) => pty.onExit(resolve));
  expect(status.signal).toBe(constants.signals.SIGKILL);
  expect(existsSync(observed)).toBe(false);
});

test("an invocation outside its own PTY group refuses to start the child", () => {
  const { root, args } = fixture("touch launched");
  const status = spawnSync(process.execPath, args, { cwd: root });
  expect(status.status).not.toBe(0);
  expect(existsSync(join(root, "launched"))).toBe(false);
});

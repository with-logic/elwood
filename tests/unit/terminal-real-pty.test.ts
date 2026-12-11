/** Real PTY input, resize, and exit with a local child (PRD §4.1 and §12, C-E2E-01). */
import { expect, test } from "vitest";
import { nodePtyFactory } from "../../src/pty/node.ts";
import { attachPtyTerminal } from "../../src/terminal/headless.ts";
import { tempDir } from "../helpers/tmp.ts";

test("C-E2E-01 a headless terminal echoes native PTY input and survives resize after exit", async () => {
  const cwd = tempDir();
  const size = { cols: 40, rows: 10 };
  const pty = nodePtyFactory({ command: "/bin/cat", args: [], cwd, env: { HOME: cwd }, size });
  let exited = false;
  const unsubscribe = pty.onExit(() => {
    exited = true;
  });
  const terminal = attachPtyTerminal(size, pty, () => {});
  try {
    await terminal.sendInput("hello from elwood\r");
    await expect
      .poll(() => terminal.snapshot().text, { timeout: 5_000 })
      .toContain("hello from elwood");
    const resized = { cols: 42, rows: 12 };
    terminal.resize(resized);
    expect(pty.resize(resized)).toBe("resized");
    expect(terminal.size).toEqual(resized);
    pty.kill("SIGTERM");
    await expect.poll(() => exited, { timeout: 5_000 }).toBe(true);
    expect(() => pty.resize({ cols: 43, rows: 12 })).not.toThrow();
  } finally {
    terminal.dispose();
    if (!exited) {
      pty.kill("SIGKILL");
      await expect.poll(() => exited, { timeout: 5_000 }).toBe(true);
    }
    unsubscribe();
  }
});

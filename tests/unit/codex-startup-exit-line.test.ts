/** Startup exit diagnostics use the completed live frame and keep sign-in text private. */
import { afterEach, expect, test, vi } from "vitest";
import { startupExitLine } from "../../src/runtime/session/startup-exit-line.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";

const terminals: ReturnType<typeof createHeadlessTerminal>[] = [];
afterEach(() => {
  for (const terminal of terminals.splice(0)) terminal.dispose();
});
function fixture() {
  const terminal = createHeadlessTerminal({ cols: 100, rows: 12 }, () => {});
  terminals.push(terminal);
  return terminal;
}

test("a normal composer or unobserved terminal supplies no error line", async () => {
  expect(startupExitLine(undefined, () => false)).toBeUndefined();
  const terminal = fixture();
  await terminal.writeOutput("› Ask Codex");
  expect(startupExitLine(terminal, () => false)).toBeUndefined();
});

test("an error line is withheld on sign-in screens and after a failed render", async () => {
  const terminal = fixture();
  await terminal.writeOutput("Error: a private login screen");
  expect(startupExitLine(terminal, () => true)).toBeUndefined();
  using _render = vi.spyOn(terminal, "renderFailed", "get").mockReturnValue(true);
  expect(startupExitLine(terminal, () => false)).toBeUndefined();
});

test("matches the final error line and masks credential-like tokens before truncation", async () => {
  const terminal = fixture();
  await terminal.writeOutput(
    "Error: Could not start the app-server thread\r\nCaused by: sk-syntheticNeverExpose",
  );
  expect(startupExitLine(terminal, () => false)).toBe("Caused by: sk-[REDACTED]");
});

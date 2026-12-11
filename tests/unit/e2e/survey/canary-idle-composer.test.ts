/** Native posture smoke must read the idle composer's own footer at the requested size (C-E2E-16). */
import { expect, test, vi } from "vitest";
import { createHeadlessTerminal } from "../../../../src/terminal/headless.ts";
import { checkIdleComposer } from "../../../e2e/canary/idle-composer.ts";
import { readNativeInputFrame } from "../../../fixtures/native-input-frame.ts";
import { capturedFrame } from "../../../helpers/captured-frames.ts";

const claude = readNativeInputFrame(
  new URL(
    "../../../fixtures/claude-2.1.310/mode-footers/plain-bypass-permissions.json",
    import.meta.url,
  ),
);
const codex = capturedFrame("codex-0.175.0/trust/high-trust-compact").trimEnd();

test.each([
  ["claude", "bypass footer", claude.text, 8, true, "ready"],
  [
    "claude",
    "quoted mode above a manual composer",
    "Earlier: bypass permissions on\n" +
      claude.text.replace("⏵⏵ bypass permissions", "⏸ manual mode"),
    10,
    false,
    "ready",
  ],
  [
    "claude",
    "working footer",
    claude.text.replace("shift+tab to cycle", "esc to interrupt"),
    8,
    false,
    "ready",
  ],
  ["codex", "compact composer", codex, 6, true, "ready"],
  ["codex", "running on an idle frame", codex, 6, false, "running"],
  ["codex", "welcome still visible", codex.replace(/^\n/, "OpenAI Codex\n"), 6, false, "ready"],
  ["codex", "composer marker without native footer", "› Ask me anything", 6, false, "ready"],
  ["codex", "resize pending", codex, 40, false, "ready"],
] as const)("C-E2E-16 %s live smoke checks %s", async (agent, _, frame, rows, matches, status) => {
  const terminal = createHeadlessTerminal({ cols: 100, rows }, () => {});
  try {
    await terminal.writeOutput(frame.trimEnd().replaceAll("\n", "\r\n"));
    await terminal.settled();
    const resize = vi.fn(async () => {});
    const mark = vi.fn();
    vi.useFakeTimers();
    const result = checkIdleComposer(agent, { terminal, resize, status }, mark);
    const verdict = matches
      ? expect(result).resolves.toBeUndefined()
      : expect(result).rejects.toThrow("native idle composer");
    await vi.advanceTimersByTimeAsync(10_000);
    await verdict;
    if (agent === "codex") expect(resize).toHaveBeenCalledExactlyOnceWith({ cols: 100, rows: 6 });
    else expect(resize).not.toHaveBeenCalled();
    expect(mark).toHaveBeenCalledExactlyOnceWith(
      agent === "codex"
        ? "decision smoke: compact Codex composer"
        : "decision smoke: Claude bypass footer",
    );
  } finally {
    vi.useRealTimers();
    terminal.dispose();
  }
});

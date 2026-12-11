/**
 * Automated startup writes observe received PTY output before writing, so a screen that
 * arrived while the previous frame was rendering is never written against a stale
 * snapshot (PRD §4.1/§5.1/§5.4, C-API-56).
 *
 * Against the pre-barrier revision (6a1f0005), the virtual-time sequence below sends a
 * skip key to the replacement prompt and the empty-write assertion fails.
 */
import { afterEach, expect, test, vi } from "vitest";
import { startCodex } from "../../src/index.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

const updateScreen = "Update available! 0.148.0 -> 0.149.1\n› 1. Update now\n  2. Skip";
/** An allowlisted Codex trust gate: recognized on `main`, so it holds without this PR. */
const trustGate =
  "Do you trust the contents of this directory?\n\n› 1. Yes, continue\n  2. No, quit\n\n  Press enter to continue";
const cleared = (frame: string) => `\u001b[2J\u001b[H${frame.replaceAll("\n", "\r\n")}`;

test("C-API-56 an update skip is withheld when a trust gate arrives mid-write", async () => {
  installFakes();
  // autotrust off: the gate is human-owned, so nothing may answer it.
  const session = await startCodex({ cwd: tempDir(), autotrust: false });
  const pty = ptys.at(-1)!;
  // `startup_prompt` activity carries the prompt id in `label`, NOT `prompt`: filtering
  // on a field that does not exist made this assertion vacuous.
  const startupPrompts: string[] = [];
  session.on("activity", (event) => {
    if (event.kind === "startup_prompt") startupPrompts.push(event.label);
  });
  const warnings: string[] = [];
  session.on("warning", (event) => warnings.push(event.code));
  // The race: the update screen RENDERED (so automation decided to skip), and the gate's
  // bytes arrive in that same turn — received, not yet observed — while the skip key is
  // still in flight. Without the barrier the key lands in the gate.
  let painted = false;
  session.on("terminal:data", () => {
    if (painted || !session.terminal.snapshot().text.includes("Skip")) return;
    painted = true;
    pty.emitData(cleared(trustGate));
  });
  try {
    vi.useFakeTimers();
    pty.emitData(cleared(updateScreen));
    // Both frames render before the first skip key is due. Then let every retry expire.
    await vi.advanceTimersByTimeAsync(100);
    expect(session.terminal.snapshot().text).toContain("No, quit");
    expect(session.status).toBe("blocked");
    await vi.advanceTimersByTimeAsync(6_000);
    expect(pty.writes).toEqual([]); // no "2" reached the gate, then or later
    // A key nobody sent must not be reported as an answered prompt.
    expect(startupPrompts).toEqual([]);
    expect(warnings).toEqual([]); // nor a write-failure warning for a key nobody sent
    expect(session.status).toBe("blocked"); // still the human's to answer
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

/**
 * Claude 2.1.341 keeps the hardware cursor hidden under a draft and draws its caret; a queued
 * message's Enter follows that verified draft (C-API-76, PRD §5.3, §5.4).
 */
import { afterEach, expect, test } from "vitest";
import { startClaude } from "../../src/index.ts";
import { drawnCaretOutput, stagedDraftFrame } from "../fixtures/claude-drawn-caret.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(resetFakes);

const instructionsLoaded = (cwd: string) => ({
  hook_event_name: "InstructionsLoaded",
  session_id: "claude-1",
  cwd,
  file_path: "/tmp/CLAUDE.md",
  memory_type: "Project",
  load_reason: "session_start",
});

test.each([
  ["one-line", "first message"],
  ["three-lines", "line one\nline two\nline three"],
] as const)("C-API-76 a captured Claude 2.1.341 %s draft at the drawn caret submits", async (name, text) => {
  const cwd = tempDir();
  installFakes({ version: "2.1.341" });
  const empty = stagedDraftFrame("empty");
  const session = await startClaude({ cwd, initialSize: { cols: empty.cols, rows: empty.rows } });
  const pty = ptys[0]!;
  try {
    pty.emitData(drawnCaretOutput(empty));
    await pty.dispatchHook(session.elwoodSessionId, instructionsLoaded(cwd));
    await session.waitForStatus((status) => status === "ready", 5_000);
    const sent = session.sendMessage(text);
    const paste = `\u001b[200~${text}\u001b[201~`;
    await expect.poll(() => pty.writes).toEqual([paste]);
    // Claude echoes the paste with its hardware cursor still hidden.
    pty.emitData(drawnCaretOutput(stagedDraftFrame(name)));
    await expect.poll(() => pty.writes, { timeout: 3_000 }).toEqual([paste, "\r"]);
    await sent;
  } finally {
    await session.teardown();
  }
});

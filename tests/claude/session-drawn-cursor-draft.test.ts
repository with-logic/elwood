/**
 * Claude 2.1.341 keeps the hardware cursor hidden under a draft and draws its input cursor; a
 * queued message's Enter follows that verified draft (C-API-76, PRD §5.3, §5.4).
 */
import { afterEach, expect, test } from "vitest";
import { startClaude } from "../../src/index.ts";
import { drawnCursorOutput, stagedDraftFrame } from "../fixtures/claude-drawn-cursor.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { ready } from "./login-helpers.ts";

afterEach(resetFakes);

test.each([
  ["one-line", "first message"],
  ["three-lines", "line one\nline two\nline three"],
] as const)("C-API-76 a captured Claude 2.1.341 %s draft at the drawn input cursor submits", async (name, text) => {
  const cwd = tempDir();
  installFakes({ version: "2.1.341" });
  const empty = stagedDraftFrame("empty");
  const session = await startClaude({ cwd, initialSize: { cols: empty.cols, rows: empty.rows } });
  const pty = ptys[0]!;
  try {
    pty.emitData(drawnCursorOutput(empty));
    await ready(cwd, session);
    await session.waitForStatus((status) => status === "ready", 5_000);
    const sent = session.sendMessage(text);
    // Teardown rejects a send still queued after a failed poll; the poll's failure is the report.
    void sent.catch(() => undefined);
    const paste = `\u001b[200~${text}\u001b[201~`;
    await expect.poll(() => pty.writes).toEqual([paste]);
    // Claude echoes the paste with its hardware cursor still hidden.
    pty.emitData(drawnCursorOutput(stagedDraftFrame(name)));
    await expect.poll(() => pty.writes, { timeout: 3_000 }).toEqual([paste, "\r"]);
    await sent;
  } finally {
    await session.teardown();
  }
});

/**
 * Guidance written into a running Claude 2.1.341 turn, on the composers Claude paints with its
 * hardware cursor hidden: the working footer that ends in `← for agents`, a draft over the plain
 * mode footer, and the queued-messages placeholder (C-API-71, C-API-76; PRD §5.3, §5.4).
 */
import { afterEach, expect, test } from "vitest";
import { startClaude } from "../../src/index.ts";
import {
  type DrawnWorkingComposerCapture,
  drawnCursor,
  drawnCursorOutput,
  drawnPlaceholderCursor,
  drawnWorkingComposerFrame,
  stagedDraftFrame,
} from "../fixtures/claude-drawn-cursor.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { ready } from "./login-helpers.ts";

afterEach(resetFakes);

const paste = (text: string) => `\u001b[200~${text}\u001b[201~`;
const wrapped = `${"A".repeat(200)} wraps across two rows of the composer`;

test("C-API-76 two steers enter a running Claude 2.1.341 turn at its drawn input cursor", async () => {
  const cwd = tempDir();
  installFakes({ version: "2.1.341" });
  const empty = stagedDraftFrame("empty");
  const session = await startClaude({ cwd, initialSize: { cols: empty.cols, rows: empty.rows } });
  const pty = ptys[0]!;
  const hook = (hook_event_name: string, fields: Record<string, unknown> = {}) =>
    pty.dispatchHook(session.elwoodSessionId, {
      hook_event_name,
      session_id: "claude-1",
      cwd,
      ...fields,
    });
  try {
    pty.emitData(drawnCursorOutput(empty));
    await ready(cwd, session);
    await session.waitForStatus((status) => status === "ready", 5_000);
    await session.sendMessage("busy");
    await hook("UserPromptSubmit", { prompt_id: "p1", prompt: "busy" });
    await session.waitForStatus((status) => status === "running", 5_000);
    const steers: [string, DrawnWorkingComposerCapture, string, DrawnWorkingComposerCapture][] = [
      ["Steer this turn.", "working-empty", drawnCursor, "one-line"],
      [wrapped, "queued-messages", drawnPlaceholderCursor, "wrapped"],
    ];
    const writes = [paste("busy"), "\r"];
    for (const [text, composer, cursor, draft] of steers) {
      pty.emitData(drawnCursorOutput(drawnWorkingComposerFrame(composer), cursor));
      await session.terminal.settled();
      const sent = session.sendGuidance(text);
      // Teardown rejects a send still queued after a failed poll; the poll's failure is the report.
      void sent.catch(() => undefined);
      writes.push(paste(text));
      await expect.poll(() => pty.writes, { timeout: 3_000 }).toEqual(writes);
      // Claude echoes the steer with its hardware cursor still hidden.
      pty.emitData(drawnCursorOutput(drawnWorkingComposerFrame(draft)));
      writes.push("\r");
      await expect.poll(() => pty.writes, { timeout: 3_000 }).toEqual(writes);
      await sent;
    }
  } finally {
    await session.teardown();
  }
});

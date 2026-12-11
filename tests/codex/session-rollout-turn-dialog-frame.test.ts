/** A matched turn end can clear a turn-owned dialog only on the current settled frame (C-CODEX-30). */
import assert from "node:assert/strict";
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { settledLiveSnapshot, subscribeRender } from "../../src/terminal/cursor.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { ptys } from "./helpers.ts";
import { legacyTrustFor } from "./launch-trust-frames.ts";
import { boundaries, launch } from "./rollout-turns-harness.ts";

async function blockedTurn() {
  const { cwd, session, attach, append, poll, paint } = await launch();
  assert(session instanceof CodexSessionImpl);
  const { start, end } = boundaries("approval");
  await attach();
  append(start);
  await poll();
  await paint(codexCommandApprovalRender);
  const statuses: string[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  const sent = session.sendMessage("queued");
  void sent.catch(() => {});
  const finish = () => {
    append(end);
    session.scanTranscript();
  };
  return { cwd, session, paint, poll, sent, statuses, finish, pty: ptys[0]! };
}

test("C-CODEX-30 a matched end holds queued input while a trust repaint replaces an approval", async () => {
  const { cwd, session, paint, poll, pty, statuses, finish, sent } = await blockedTurn();
  expect(session.status).toBe("blocked");
  pty.emitData(`\x1b[2J\x1b[H${tty(legacyTrustFor(cwd))}`);
  finish();
  expect(statuses).toEqual([]);
  await poll();
  expect(statuses).toEqual([]);
  expect(pty.writes).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_500);
  await sent;
  expect(pty.writes).toEqual(["\x1b[200~queued\x1b[201~", "\r"]);
});

test("C-CODEX-30 a drawn trust frame holds the end before its attention observer runs", async () => {
  const { cwd, session, paint, poll, pty, statuses, finish } = await blockedTurn();
  const trust = legacyTrustFor(cwd);
  let drawnText: string | undefined;
  const off = subscribeRender(session.terminal, () => {
    off();
    drawnText = settledLiveSnapshot(session.terminal)?.text;
    finish();
  });
  await paint(tty(trust));
  await poll();
  expect(drawnText).toContain("Do you trust the contents of this directory?");
  expect(statuses).toEqual([]);
  expect(pty.writes).toEqual([]);
});

test("C-CODEX-30 an unclassified repaint cannot inherit the last approval's clearance", async () => {
  const { session, paint, poll, statuses, pty, finish } = await blockedTurn();
  expect(session.status).toBe("blocked");
  await paint("");
  finish();
  await poll();
  expect(statuses).toEqual([]);
  expect(pty.writes).toEqual([]);
});

test("C-CODEX-30 a pending synchronized approval releases when the same dialog settles", async () => {
  const { session, poll, statuses, pty, finish } = await blockedTurn();
  expect(session.status).toBe("blocked");
  pty.emitData("\x1b[?2026h");
  await poll();
  finish();
  expect(statuses).toEqual([]);
  await poll();
  expect(statuses).toEqual([]);
  pty.emitData("\x1b[?2026l");
  await poll();
  expect(statuses[0]).toBe("ready");
});

test("C-CODEX-30 a failed terminal render cannot authorize dialog clearance", async () => {
  const { session, poll, pty, statuses, finish } = await blockedTurn();
  expect(session.status).toBe("blocked");
  const fail = vi.spyOn(session.terminal.xterm, "write").mockImplementationOnce(() => {
    throw new Error("xterm write failed");
  });
  try {
    await expect(session.terminal.writeOutput("lost repaint")).rejects.toThrow(
      "xterm write failed",
    );
    expect(session.terminal.renderFailed).toBe(true);
    finish();
    await poll();
    expect(statuses).toEqual([]);
    expect(pty.writes).toEqual([]);
  } finally {
    fail.mockRestore();
  }
});

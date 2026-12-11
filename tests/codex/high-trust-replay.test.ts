/** Replay Codex high-trust startup and its six-row composer after resize (C-E2E-16). */
import { expect, test, vi } from "vitest";
import { codexTrustClearance } from "../../src/codex/screen-table.ts";
import { trustView } from "../../src/core/trust/view.ts";
import { readSessionRecord } from "../../src/state/store.ts";
import { resizeRepaintMs } from "../../src/terminal/resize-repaint.ts";
import { codexComposer, codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { start } from "./backstop-harness.ts";
import { ptys, tempDir } from "./helpers.ts";

test("C-E2E-16 a highTrust Codex persists both launch settings and its compact composer is recognized as trust-clearance evidence after resize", async () => {
  const stateDir = tempDir();
  const { session, paint } = await start({ stateDir, highTrust: true, autotrust: true, hooks: {} });
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(session.status).toBe("ready");
  expect(readSessionRecord(stateDir, session.elwoodSessionId).codex.launch).toEqual({
    sandbox: "danger-full-access",
    approvalPolicy: "never",
  });
  const size = { cols: 100, rows: 6 };
  await session.resize(size);
  const frame = capturedFrame("codex-0.175.0/trust/high-trust-compact").trimEnd();
  ptys[0]!.emitData(`\u001b[2J\u001b[H${codexTty(frame)}`);
  await vi.advanceTimersByTimeAsync(resizeRepaintMs);
  await session.terminal.settled();
  const compact = session.terminal.snapshot().text;
  expect(compact).not.toContain("OpenAI Codex");
  expect(compact).toMatch(/^› Ask Codex/m);
  expect(trustView(compact, "codex", (text) => codexTrustClearance(text, size)).kind).toBe("clear");
});

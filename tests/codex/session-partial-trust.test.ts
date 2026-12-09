/** Keep caller input out of a partial Codex trust repaint after readiness (C-TRUST-01). */

import { afterEach, expect, test, vi } from "vitest";
import { startCodex } from "../../src/index.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { becomeReady, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { legacyTrustFor } from "./launch-trust-frames.ts";

afterEach(resetFakes);

test("C-TRUST-01 a ready session holds input while only the trust header is visible", async () => {
  installFakes();
  const cwd = tempDir();
  const session = await startCodex({ cwd, autotrust: true });
  const pty = ptys[0]!;
  let settled: Promise<void> | undefined;
  try {
    pty.emitData(codexTty(codexComposer));
    await session.terminal.settled();
    const hookReply = await becomeReady(session.elwoodSessionId, cwd);
    expect(hookReply.exitCode).toBe(0);
    await expect.poll(() => session.status).toBe("ready");

    const attention: string[] = [];
    session.on("activity", (event) => event.kind === "attention" && attention.push(event.label));
    pty.emitData(
      "\u001b[2J\u001b[HDo you trust the contents of this directory?\r\n› 1. Yes, continue",
    );
    await session.terminal.settled();
    vi.useFakeTimers();
    const queued = session.sendMessage("held");
    settled = queued.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);
    expect(attention).toEqual([]);

    pty.emitData(`\u001b[2J\u001b[H${tty(legacyTrustFor(cwd))}`);
    await vi.waitFor(() => expect(pty.writes).toEqual(["1\r"]));
    pty.emitData(`\u001b[2J\u001b[H${codexTty(codexComposer)}`);
    await vi.advanceTimersByTimeAsync(500);
    await queued;
    expect(pty.writes).toContain("\u001b[200~held\u001b[201~");
  } finally {
    vi.useRealTimers();
    await session.kill();
    await settled;
  }
});

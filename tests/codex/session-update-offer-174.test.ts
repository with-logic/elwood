/**
 * A Codex 0.174 session skips its update offer and owns the ruled boot composer Codex repaints
 * after the skip, through the session's own wiring: the width of the terminal that drew the
 * repaint reaches the skip (C-CODEX-27, C-CODEX-29). Real 0.174.0 captures at 100×30.
 */

import { afterEach, expect, test, vi } from "vitest";
import { repaintGraceMs } from "../../src/codex/update/skip-attempt.ts";
import { firstKeyDelayMs } from "../../src/codex/update-prompt.ts";
import { pasteSettleDelayMs } from "../../src/core/input/index.ts";
import { type ElwoodActivityEvent, startCodex } from "../../src/index.ts";
import { codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import type { FakePty } from "../helpers/fake-pty.ts";
import { installFakes, ptys, resetFakes, settleMs, tempDir } from "./helpers.ts";

afterEach(resetFakes);

const v174 = "codex-0.174.0/update";
/** Each capture fills all 30 rows; a final newline would scroll the composer off its row. */
const frame = (capture: string) => capturedFrame(`${v174}/${capture}`).trimEnd();

/** Let the terminal finish the replayed frame and input observe the result. */
async function paint(pty: FakePty, text: string): Promise<void> {
  pty.emitData(`\u001b[2J\u001b[H${text}`);
  await vi.advanceTimersByTimeAsync(settleMs);
}

test("C-CODEX-29 a start skips Codex 0.174's offer and owns its ruled boot repaint", async () => {
  installFakes();
  const session = await startCodex({ cwd: tempDir(), initialSize: { cols: 100, rows: 30 } });
  const activity: Pick<ElwoodActivityEvent, "kind" | "label">[] = [];
  session.on("activity", ({ kind, label }) => {
    if (kind === "startup_prompt") activity.push({ kind, label });
  });
  vi.useFakeTimers();
  const pty = ptys.at(-1)!;
  try {
    const sent = session.sendMessage("queued at launch");
    sent.catch(() => {});
    // Codex hides the cursor on the offer and shows it again in its composer.
    await paint(pty, `${tty(frame("offer-100x30"))}\u001b[?25l`);
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(pty.writes).toEqual(["2"]);
    await paint(pty, codexTty(frame("start-boot-composer")));
    // Codex took 8 s to configure itself: the skip owns the repaint past its grace.
    await vi.advanceTimersByTimeAsync(repaintGraceMs);
    expect(pty.writes, "the boot repaint is no configured composer").toEqual(["2"]);
    await paint(pty, codexTty(frame("start-skipped-composer")));
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
    expect(pty.writes).toEqual(["2", "\u001b[200~queued at launch\u001b[201~", "\r"]);
    await sent;
    expect(activity).toEqual([{ kind: "startup_prompt", label: "update" }]);
  } finally {
    vi.useRealTimers();
    await session.stop();
  }
});

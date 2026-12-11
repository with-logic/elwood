/**
 * Two ergonomic sends across an auto-mode turn end, on Claude 2.1.332's captured screens. The
 * first send completes on its `Stop` before awaited input sees an empty composer, so its
 * writer is cancelled with the draft already taken. The second send then finds an idle
 * composer that clear keys would not repaint, after the turn-end hold has kept the screen
 * still. Cleanup releases the taken draft on the writer's own proof, and the second send
 * submits without clear keys (C-API-56, C-ATTN-10, PRD §5.3, §5.8).
 */
import { afterEach, expect, test, vi } from "vitest";
import { pasteSettleDelayMs } from "../../src/core/input/index.ts";
import { FALLBACK_QUIET_MS } from "../../src/core/simple/turn/defaults.ts";
import { idleScreen, offerScreen, workingText } from "../fixtures/offer-frames.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";
import { advanceUntil } from "../helpers/advance-until.ts";
import type { FakePty } from "../helpers/fake-pty.ts";

afterEach(resetAdapters);

const first = "Remember the word axolotl.";
const second = "Which word did I ask you to remember?";
const paste = (prompt: string) => `\u001b[200~${prompt}\u001b[201~`;
const paintEnd = (pty: FakePty) => pty.emitData(idleScreen);
const paintNothing = () => undefined;

test.each([
  { end: "before the first send completes", beforeReply: paintEnd, afterReply: paintNothing },
  { end: "after the first send completes", beforeReply: paintNothing, afterReply: paintEnd },
])("C-API-56 C-ATTN-10 a second send follows an auto-mode turn whose end frame paints $end", async ({
  beforeReply,
  afterReply,
}) => {
  const { helper, cwd, facade } = createFacadeFixture("claude", {
    initialSize: { cols: 140, rows: 40 },
  });
  const live = await facade.start();
  const pty = helper.ptys[0]!;
  const hooks = nativeHooks("claude", live, cwd, pty);
  const submitWorking = async ({ turnId, prompt }: { turnId: string; prompt: string }) => {
    pty.emitData(offerScreen(workingText));
    await hooks.submit(turnId, prompt);
    // The Stop below arrives while Claude is still visibly working.
    const working = live.terminal.settled();
    await vi.advanceTimersByTimeAsync(1);
    await working;
  };
  let replies: Promise<unknown> | undefined;
  try {
    await hooks.ready();
    pty.emitData(idleScreen);
    await live.waitForStatus((status) => status === "ready", 1_000);
    await live.terminal.settled();
    vi.useFakeTimers();

    const firstReply = facade.send(first);
    replies = firstReply.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
    expect(pty.writes).toContain("\r");
    await submitWorking({ turnId: "turn-1", prompt: first });
    expect(live.status).toBe("running");
    // Claude fires Elwood's `Stop` while it still draws the turn as working.
    await hooks.stop("turn-1");
    beforeReply(pty);
    await vi.advanceTimersByTimeAsync(FALLBACK_QUIET_MS);
    expect(await firstReply).toBe("");
    afterReply(pty);

    // Only the two pastes and their Enters: no clear keys went to the empty composer.
    const secondReply = facade.send(second);
    replies = secondReply.catch(() => undefined);
    await advanceUntil(() => pty.writes.length >= 4, { timeoutMs: 3_000 });
    expect(pty.writes).toEqual([paste(first), "\r", paste(second), "\r"]);
    await submitWorking({ turnId: "turn-2", prompt: second });
    await hooks.stop("turn-2");
    pty.emitData(idleScreen);
    await vi.advanceTimersByTimeAsync(FALLBACK_QUIET_MS);
    expect(await secondReply).toBe("");
  } finally {
    vi.useRealTimers();
    await facade.teardown();
    await replies;
  }
});

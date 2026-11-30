/**
 * A resize that takes rows away cuts Claude's auto-mode offer short in Elwood's own terminal,
 * which drops the rows below the cursor on its menu, until Claude repaints; Claude's first
 * output after the resize shows that frame. A live session classifies no frame until the
 * repaint has had time to land, so the offer's `blocked` status holds, and then classifies
 * the frame it shows (C-PTY-09, PRD §5.3).
 */
import { afterEach, expect, test, vi } from "vitest";
import { isClaudeAutoModeOffer } from "../../src/claude/auto-mode/offer.ts";
import { resizeRepaintMs } from "../../src/terminal/resize-repaint.ts";
import { idleScreen, offerOnScreen, permissionScreen } from "../fixtures/offer-frames.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";
import type { FakePty } from "../helpers/fake-pty.ts";

afterEach(resetAdapters);

const down = "\u001b[B";
/** Claude 2.1.332's first output after a resize, 1 ms in: it re-enables mouse tracking. */
const mouseTracking = "\u001b[?1000h\u001b[?1002h\u001b[?1003h\u001b[?1006h";
/** Ten rows fewer than the session's 140x40. */
const short = { cols: 140, rows: 30 };
/** Longer than a render batch, so that the terminal shows and settles each frame on its own. */
const frameMs = 50;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A 140x40 Claude session blocked on the human's offer, and the statuses it reports next. */
async function blockedOnHumansOffer() {
  const { helper, cwd, facade } = createFacadeFixture("claude", {
    initialSize: { cols: 140, rows: 40 },
  });
  const live = await facade.start();
  const pty: FakePty = helper.ptys[0]!;
  await nativeHooks("claude", live, cwd, pty).ready();
  await vi.waitUntil(() => live.status === "ready");
  pty.emitData(offerOnScreen);
  await vi.waitUntil(() => live.status === "blocked");
  // A key on the menu hands the offer to the human, so no decline of Elwood's touches it.
  await facade.sendKeys(down);
  const statuses: string[] = [];
  live.on("status", (event) => statuses.push(event.status));
  /** Resizes the session to `short`, and returns the frame Claude's first output renders. */
  const cutShort = async () => {
    await live.resize(short);
    pty.emitData(mouseTracking);
    await wait(frameMs);
    return live.terminal.snapshot().text;
  };
  return { facade, live, pty, statuses, cutShort };
}

test("C-PTY-09 a resize that cuts the auto-mode offer short leaves the session blocked", async () => {
  const { facade, live, pty, statuses, cutShort } = await blockedOnHumansOffer();
  try {
    expect(isClaudeAutoModeOffer(await cutShort())).toBe(false);
    expect(live.status).toBe("blocked");
    // Claude repaints the offer at the new size before the wait ends.
    pty.emitData(offerOnScreen);
    await wait(resizeRepaintMs + frameMs);
    expect(isClaudeAutoModeOffer(live.terminal.snapshot().text)).toBe(true);
    expect(statuses, "the offer stayed blocked").toEqual([]);
    expect(pty.writes).toEqual([down]);
  } finally {
    await facade.teardown();
  }
});

test("C-PTY-09 a frame shown while the session waits for the repaint is classified once it has landed", async () => {
  const { facade, live, pty, statuses } = await blockedOnHumansOffer();
  const data: string[] = [];
  live.on("terminal:data", (event) => data.push(event.data));
  const replayed = data.length; // a new subscriber is sent what the session showed so far
  try {
    const resizedAt = performance.now();
    // Any change of size waits for the repaint; a wider one keeps the 40-row screens whole.
    await live.resize({ cols: 150, rows: 40 });
    // The human's offer closes, and Claude repaints its idle screen at the new size.
    pty.emitData(mouseTracking);
    await wait(frameMs);
    pty.emitData(idleScreen);
    await wait(frameMs);
    expect(live.status, "no frame is classified until the repaint has had time").toBe("blocked");
    await vi.waitUntil(() => statuses.length > 0, { timeout: 2_000 });
    // Node timers can fire a millisecond early, so allow a few.
    expect(performance.now() - resizedAt).toBeGreaterThanOrEqual(resizeRepaintMs - 25);
    expect(statuses).toEqual(["ready"]);
    // The render the wait ends with reads the screen again, with no terminal:data of its own.
    expect(data.slice(replayed)).toEqual([mouseTracking, idleScreen]);
  } finally {
    await facade.teardown();
  }
});

test("C-PTY-09 C-API-56 a resize that starts during a session's drain still holds queued input", async () => {
  const { helper, cwd, facade } = createFacadeFixture("claude", {
    initialSize: { cols: 140, rows: 40 },
  });
  const live = await facade.start();
  const pty = helper.ptys[0]!;
  try {
    await nativeHooks("claude", live, cwd, pty).ready();
    await expect.poll(() => live.status).toBe("ready");
    pty.emitData(idleScreen);
    await live.terminal.settled();

    vi.useFakeTimers();
    const { xterm } = live.terminal;
    const write = xterm.write.bind(xterm);
    const held: (() => void)[] = [];
    const pause = vi.spyOn(xterm, "write").mockImplementation((data, done) => {
      held.push(() => write(data, done));
    });
    pty.emitData(permissionScreen);
    const finished = vi.fn();
    const drained = live.terminal.settled().then(finished);
    expect(held).toHaveLength(1);
    await live.resize({ cols: 150, rows: 40 });
    const queued = live.sendMessage("after the dialog");
    void queued.catch(() => {});
    pause.mockRestore();
    held[0]!();
    await vi.advanceTimersByTimeAsync(resizeRepaintMs - 1);

    expect(finished).not.toHaveBeenCalled();
    expect(live.status).toBe("running"); // queued submission claims the turn before its write
    expect(pty.writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await drained;

    expect(live.status).toBe("blocked");
    expect(pty.writes).toEqual([]);
    pty.emitData(idleScreen);
    await vi.advanceTimersByTimeAsync(1_000);
    await queued;
    expect(pty.writes).toEqual(["\u001b[200~after the dialog\u001b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});

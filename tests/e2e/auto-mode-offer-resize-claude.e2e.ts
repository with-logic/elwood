/**
 * A resize that takes rows away while Claude's auto-mode setup offer shows cuts the offer
 * short in Elwood's own terminal until Claude repaints: the rows below the cursor, on the
 * offer's menu, are dropped. Elwood settles and classifies no frame until that repaint has
 * had time to land, so the offer's `blocked` status holds, a human's offer gets no Esc, and
 * Elwood's own decline waits for the repaint. Each test drags the size and holds Elwood's
 * view of the CLI from the first chunk the drag brings, as a loaded machine delays the
 * repaint. Implements C-PTY-09 (PRD §5.3) and C-CLAUDE-27 (§5.1).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  isClaudeAutoModeOffer,
  isClaudeAutoModeOfferMenu,
} from "../../src/claude/auto-mode/offer.ts";
import type { ElwoodSessionStatus } from "../../src/index.ts";
import {
  type ClaudeSessionApi,
  type ElwoodActivityEvent,
  startClaude,
  type TerminalSize,
} from "../../src/index.ts";
import { resizeRepaintMs } from "../../src/terminal/resize-repaint.ts";
import {
  offerActions,
  offerSessionOptions,
  offerSetupState,
  offerShown,
  seedOffer,
} from "./auto-mode-offer.ts";
import {
  cleanup,
  hookNamed,
  makeProject,
  observeSession,
  skipIf,
  skipNow,
  skipReason,
  skipTurns,
  waitFor,
} from "./helpers.ts";
import { holdCliOutput } from "./output-hold.ts";

/** Every string Elwood writes to Claude in this process, and when. */
const writes: { readonly at: number; readonly data: string }[] = [];
const actions = offerActions();
/** How long to hold the CLI's output from Elwood after the first chunk the next resize brings. */
let holdAfterResizeMs: number | undefined;
holdCliOutput({
  input: (data) => writes.push({ at: performance.now(), data }),
  output: (data, output) => {
    actions.observe(data);
    // Claude answers each resize with a 32-byte chunk that re-enables mouse tracking, then
    // with its repaint 8–12 ms later; Elwood's frame between the two is cut short.
    if (holdAfterResizeMs === undefined || output.holding) return;
    output.hold(holdAfterResizeMs);
    holdAfterResizeMs = undefined;
  },
});

/**
 * A drag from the session's 140x40: twelve rows fewer first, which cuts the offer short,
 * then on, 100 ms apart. Each resize keeps Elwood's wait for the repaint open.
 */
const drag: readonly TerminalSize[] = [28, 32, 28, 30].map((rows) => ({ cols: 140, rows }));
/** Past the drag's last resize, inside the 300 ms after it that Elwood waits for a repaint. */
const holdMs = 400;

/** Drags `session` through `drag`, holding Claude's output from Elwood for `holdMs`. */
async function dragHeld(session: ClaudeSessionApi) {
  holdAfterResizeMs = holdMs;
  for (const [index, size] of drag.entries()) {
    if (index > 0) await delay(100);
    await session.resize(size);
  }
}

/** A named auto-mode session whose first turn ended under the offer, and what it reported. */
async function sessionUnderOffer(name: string) {
  seedOffer();
  actions.reset();
  const project = makeProject("claude");
  const session = await startClaude(offerSessionOptions(project, name));
  const observed = observeSession(session);
  const declines: ElwoodActivityEvent[] = [];
  const statuses: { readonly at: number; readonly status: ElwoodSessionStatus }[] = [];
  let menuSeenAt: number | undefined;
  session.on("activity", (activity) => {
    if (activity.kind === "startup_prompt" && activity.label === "auto_mode_setup")
      declines.push(activity);
  });
  session.on("status", (event) => statuses.push({ at: performance.now(), status: event.status }));
  // Elwood's decline starts on the render that first shows the menu, before this listener.
  session.on("terminal:data", () => {
    if (menuSeenAt === undefined && isClaudeAutoModeOfferMenu(session.terminal.snapshot().text))
      menuSeenAt = performance.now();
  });
  try {
    await waitFor(() => (session.status === "ready" ? true : undefined), "initial ready", 120_000);
    await session.sendMessage("Reply with exactly OK.");
    await waitFor(() => hookNamed(observed.hooks, "Stop"), "turn Stop", 90_000);
    const shown = await offerShown(session);
    return { session, observed, declines, statuses, shown, menuSeenAt: () => menuSeenAt };
  } catch (error) {
    observed.dispose();
    await cleanup(session);
    throw error;
  }
}

test("C-PTY-09 a drag neither unblocks the human's auto-mode offer nor declines it", {
  skip: skipIf(skipReason("claude"), skipTurns),
  timeout: 240_000,
}, async (t) => {
  let session: ClaudeSessionApi | undefined;
  try {
    const started = await sessionUnderOffer("Offer Drag Human");
    session = started.session;
    const live = session;
    const screen = () => live.terminal.snapshot().text;
    if (!started.shown) {
      skipNow(t, `Claude did not offer auto-mode setup:\n${screen()}`);
      return;
    }
    // A key on the menu, before Elwood's decline, hands the offer to the human.
    await live.sendKeys("\u001b[B");
    // Past Elwood's first check, 750 ms after it saw the menu.
    await delay(1_500);
    assert.equal(live.status, "blocked");
    const since = performance.now();
    await dragHeld(live);
    // Past the 750 ms a decline restarted by the cut-short frame would wait before its Esc.
    await delay(2_500);
    const after = <T extends { readonly at: number }>(items: readonly T[]) =>
      items.filter((item) => item.at >= since);
    assert.deepEqual(after(writes), [], "Elwood wrote nothing to the human's offer");
    assert.deepEqual(after(started.statuses), [], "the offer stayed blocked through the drag");
    assert.equal(live.status, "blocked");
    assert.match(screen(), /❯ 2\. Not now/, "the human's offer is still up, unanswered");
    assert.deepEqual(started.declines, [], "Elwood did not decline the human's offer");
    assert.equal(offerSetupState()?.["dismissedAt"], undefined, "no Esc chose Not now");
    started.observed.dispose();
  } finally {
    await cleanup(session);
  }
});

test("C-PTY-09 Elwood's decline of the auto-mode offer waits out a drag", {
  skip: skipIf(skipReason("claude"), skipTurns),
  timeout: 240_000,
}, async (t) => {
  let session: ClaudeSessionApi | undefined;
  try {
    const started = await sessionUnderOffer("Offer Drag Decline");
    session = started.session;
    const live = session;
    const screen = () => live.terminal.snapshot().text;
    const seenAt = started.menuSeenAt();
    if (!started.shown || seenAt === undefined) {
      skipNow(t, `Claude did not offer auto-mode setup:\n${screen()}`);
      return;
    }
    // Elwood's first check, 750 ms after it saw the menu, lands inside the held view.
    const startIn = seenAt + 500 - performance.now();
    assert.ok(startIn > 0, "the drag starts before Elwood's first check");
    await delay(startIn);
    const since = performance.now();
    await dragHeld(live);
    const draggedAt = performance.now();
    await waitFor(() => started.declines[0], "Elwood's decline", 15_000);
    const esc = writes.find((write) => write.at >= since && write.data === "\u001b");
    assert.ok(esc, "Elwood's Esc went out after the drag began");
    // Node timers can fire a millisecond early, so allow a few.
    const repainted = draggedAt + resizeRepaintMs - 25;
    assert.ok(esc.at >= repainted, "Elwood's Esc waited out the repaint after the last resize");
    const early = started.statuses.filter((entry) => entry.at >= since && entry.at < esc.at);
    assert.deepEqual(early, [], "the offer stayed blocked until Elwood's Esc");
    assert.ok(!isClaudeAutoModeOffer(screen()), `the offer is gone:\n${screen()}`);
    assert.equal(typeof offerSetupState()?.["dismissedAt"], "number", "Esc chose Not now");
    assert.equal(started.declines.length, 1, "one decline is reported");
    assert.equal(actions.yesChosen, false, "the offer's Yes was never chosen");
    assert.equal(actions.setupOpened, false, "no setup step opened");
    started.observed.dispose();
  } finally {
    await cleanup(session);
  }
});

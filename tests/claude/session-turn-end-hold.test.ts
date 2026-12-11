/**
 * Claude mounts its auto-mode offer when a turn's query ends, before the frame that paints
 * it, while Elwood may already report `ready`. Input queued during the turn waits for a
 * stable end frame, however the turn ends and even when a status observer throws, so the
 * offer holds it instead of taking its Enter while Elwood declines the offer; and resumed
 * work ends the hold (C-ATTN-10, C-ATTN-09, C-CLAUDE-27, C-API-37, PRD §5.3).
 */
import { afterEach, expect, test, vi } from "vitest";
import { turnEndSettleMs } from "../../src/claude/session/turn-end-hold.ts";
import type { ClaudeSessionApi } from "../../src/index.ts";
import {
  idleScreen,
  offerOnScreen,
  offerScreen,
  permissionScreen,
  workingText,
} from "../fixtures/offer-frames.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";
import type { FakePty } from "../helpers/fake-pty.ts";

afterEach(resetAdapters);

const prompt = "Check: line one.\nLine two.\nReply with exactly OK.";
const paste = `\u001b[200~${prompt}\u001b[201~`;
const guidance = "also check the tests";

/** A 140x40 auto-mode session in a turn; `onReady` observes every later `ready`. */
async function inTurn(onReady?: () => void) {
  const fixture = createFacadeFixture("claude", { initialSize: { cols: 140, rows: 40 } });
  const live = await fixture.facade.start();
  const pty = fixture.helper.ptys[0]!;
  const hooks = nativeHooks("claude", live, fixture.cwd, pty);
  await hooks.ready();
  await live.waitForStatus((status) => status === "ready", 1_000);
  pty.emitData(offerScreen(workingText));
  await hooks.submit("turn-1", "first");
  await live.waitForStatus((status) => status === "running", 1_000);
  await live.terminal.settled();
  vi.useFakeTimers();
  if (onReady)
    live.on("status", ({ status }) => {
      if (status === "ready") onReady();
    });
  const teardown = () => {
    vi.useRealTimers();
    return fixture.facade.teardown();
  };
  return { teardown, live, pty, hooks };
}

/** The same, with `prompt` queued behind the turn. */
async function queuedBehindTurn(onReady?: () => void) {
  const turn = await inTurn(onReady);
  const sending = turn.live.sendMessage(prompt);
  void sending.catch(() => undefined);
  return { ...turn, sending };
}

const decisions = (live: ClaudeSessionApi) =>
  live.statusDecisions().map(({ evidence, to }) => `${evidence}:${to}`);

/** Stop virtual time at the first observable state, before the next input or frame. */
async function until(ready: () => boolean, timeoutMs = 1_000) {
  for (let elapsed = 0; elapsed < timeoutMs && !ready(); elapsed += 25)
    await vi.advanceTimersByTimeAsync(25);
  expect(ready()).toBe(true);
}

/**
 * What was written before the offer painted, behind it until Elwood's own decline went out
 * (C-CLAUDE-27), and once it closed.
 */
async function writesAroundOffer(live: ClaudeSessionApi, pty: FakePty) {
  await vi.advanceTimersByTimeAsync(turnEndSettleMs / 2);
  const before = [...pty.writes];
  pty.emitData(offerOnScreen);
  await until(() => live.status === "blocked");
  await until(() => pty.writes.length > 0, 3_000);
  await vi.advanceTimersByTimeAsync(100);
  const behind = [...pty.writes];
  pty.emitData(idleScreen);
  await until(() => pty.writes.length >= 3, 3_000);
  return { before, behind, after: [...pty.writes] };
}

/** Only the decline goes out behind the offer; once it closes, the message submits once. */
const heldBehindOffer = { before: [], behind: ["\u001b"], after: ["\u001b", paste, "\r"] };

const throwing = () => {
  throw new Error("status observer failed");
};

test("C-ATTN-10 input queued during a turn waits past its Stop for the offer", async () => {
  const { teardown, pty, live, hooks, sending } = await queuedBehindTurn();
  try {
    // The Stop hook ends the turn while the screen still shows it working.
    await hooks.stop("turn-1", "OK");
    await vi.advanceTimersByTimeAsync(400);
    expect(await writesAroundOffer(live, pty)).toEqual(heldBehindOffer);
    await sending;
  } finally {
    await teardown();
  }
});

test("C-ATTN-10 an end frame without the offer releases nothing until it has stayed unchanged", async () => {
  const { teardown, pty, live, hooks, sending } = await queuedBehindTurn();
  try {
    await hooks.stop("turn-1", "OK");
    // A frame that shows neither the turn working nor the offer Claude has mounted.
    pty.emitData(idleScreen);
    expect(await writesAroundOffer(live, pty)).toEqual(heldBehindOffer);
    await sending;
  } finally {
    await teardown();
  }
});

test("C-ATTN-10 a status observer that throws at the Stop's ready does not skip the hold", async () => {
  const { teardown, pty, live, hooks, sending } = await queuedBehindTurn(throwing);
  try {
    await hooks.stop("turn-1", "OK");
    expect(await writesAroundOffer(live, pty)).toEqual(heldBehindOffer);
    await sending;
  } finally {
    await teardown();
  }
});

test("C-ATTN-10 a turn that ends on screen before its Stop holds input, even when an observer throws", async () => {
  const { teardown, pty, live, sending } = await queuedBehindTurn(throwing);
  try {
    // The rendered end alone reaches `ready`, and its observer throws. The queued send
    // then starts, so the session reads `running` while its writes wait.
    pty.emitData(idleScreen);
    await until(() => decisions(live).includes("rendered_turn_ended:ready"));
    expect(await writesAroundOffer(live, pty)).toEqual(heldBehindOffer);
    await sending;
  } finally {
    await teardown();
  }
});

test("C-ATTN-10 a turn that a dismissed dialog ends holds input past that dialog", async () => {
  const { teardown, pty, live, sending } = await queuedBehindTurn();
  try {
    pty.emitData(permissionScreen);
    await until(() => live.status === "blocked");
    // Dismissing the dialog ends the turn: one frame shows the idle composer in its place.
    pty.emitData(idleScreen);
    await until(() => decisions(live).includes("blocking_prompt_cleared:ready"));
    expect(await writesAroundOffer(live, pty)).toEqual(heldBehindOffer);
    await sending;
  } finally {
    await teardown();
  }
});

test("C-ATTN-10 C-API-37 the next rendered turn ends the last turn's hold", async () => {
  const { teardown, pty, live, hooks } = await inTurn();
  try {
    await hooks.stop("turn-1", "OK");
    await until(() => live.status === "ready");
    // Nothing is queued while the end frame shows; then the next turn renders, as one a
    // human typed into the terminal does.
    pty.emitData(idleScreen);
    await until(() => live.statusDecisions().at(-1)?.evidence === "rendered_turn_ended");
    pty.emitData(offerScreen(workingText.replace("Probe Offer", "Probe Offer, again")));
    await until(() => live.status === "running");
    const sending = live.sendGuidance(guidance);
    await vi.advanceTimersByTimeAsync(turnEndSettleMs - 1);
    expect(pty.writes).toEqual([`\u001b[200~${guidance}\u001b[201~`, "\r"]);
    await sending;
  } finally {
    await teardown();
  }
});

test("C-ATTN-10 C-API-37 work that resumes as a dialog clears ends the last turn's hold", async () => {
  const { teardown, pty, live, hooks } = await inTurn();
  try {
    await hooks.stop("turn-1", "OK");
    await until(() => live.status === "ready");
    pty.emitData(permissionScreen);
    await until(() => live.status === "blocked");
    pty.emitData(offerScreen(workingText.replace("Probe Offer", "Probe Offer, again")));
    await until(() => decisions(live).includes("blocking_prompt_cleared:running"));
    const sending = live.sendGuidance(guidance);
    await vi.advanceTimersByTimeAsync(turnEndSettleMs - 1);
    expect(pty.writes).toEqual([`\u001b[200~${guidance}\u001b[201~`, "\r"]);
    await sending;
  } finally {
    await teardown();
  }
});

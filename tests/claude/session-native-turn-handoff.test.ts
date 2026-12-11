/** Keep queued input with the active Claude owner when native turns overlap (C-TURN-01). */
import { afterEach, expect, test, vi } from "vitest";
import { claudeScreenFactTable } from "../../src/claude/screen-table.ts";
import { readScreenFacts } from "../../src/core/screen-facts.ts";
import { TurnStateWatcher } from "../../src/core/turn-state.ts";
import { idleText, offerScreen, workingText } from "../fixtures/offer-frames.ts";
import { resetFakes } from "./helpers.ts";
import {
  captureClaudeScan,
  startPromptActivitySession,
  user,
} from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
  resetFakes();
});

test.each([
  false,
  true,
])("C-TURN-01 an outgoing idle frame cannot end the successor (outgoing work rendered before takeover=%s)", async (renderFirst) => {
  const scan = captureClaudeScan();
  const h = await startPromptActivitySession();
  try {
    await h.submit("first", "first");
    h.pty.emitData(offerScreen(workingText));
    if (renderFirst) await h.session.terminal.settled();
    h.append(user("successor", []));
    scan();
    expect(h.session.statusDecisions().at(-1)?.evidence).toBe("transcript_turn_started");
    const queued = h.session.sendMessage("after successor");
    void queued.catch(() => {});
    const before = h.pty.writes.length;
    const decisions = h.session.statusDecisions().length;
    await h.session.terminal.settled();
    await h.paint();
    expect(
      h.session
        .statusDecisions()
        .slice(decisions)
        .some((d) => d.to === "ready"),
    ).toBe(false);
    expect(h.session.status).toBe("running");
    expect(h.pty.writes).toHaveLength(before);
    await h.hook({ hook_event_name: "Stop", prompt_id: "successor" });
    await queued;
    expect(h.pty.writes.slice(before)).toEqual(["\x1b[200~after successor\x1b[201~", "\r"]);
  } finally {
    await h.session.kill();
  }
});

test("C-TURN-01 C-HOOK-24 a tagged Stop admitted by a guidance hold cannot finish a different intervening owner", async () => {
  const scan = captureClaudeScan();
  const h = await startPromptActivitySession();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let pending: Promise<unknown> | undefined;
  try {
    await h.submit("first", "first");
    await h.session.sendGuidance("follow up");
    await h.submit("follow up", "first");
    await h.hook({ hook_event_name: "Stop", prompt_id: "first" });
    expect(h.session.status).toBe("running");
    h.session.on("hook:Stop", async () => {
      entered.resolve();
      await release.promise;
      return undefined;
    });
    pending = h.hook({ hook_event_name: "Stop", prompt_id: "delayed-unseen" });
    await entered.promise;
    h.append(user("successor", []));
    scan();
    expect(h.session.statusDecisions().at(-1)?.evidence).toBe("transcript_turn_started");
    const queued = h.session.sendMessage("after successor");
    void queued.catch(() => {});
    const before = h.pty.writes.length;
    release.resolve();
    await pending;
    expect(h.session.status).toBe("running");
    // A replay arriving after the successor has been identified has no stronger claim.
    await h.hook({ hook_event_name: "Stop", prompt_id: "delayed-unseen" });
    expect(h.session.status).toBe("running");
    expect(h.pty.writes).toHaveLength(before);
    await h.hook({ hook_event_name: "Stop", prompt_id: "successor" });
    await queued;
    expect(h.pty.writes.slice(before)).toEqual(["\x1b[200~after successor\x1b[201~", "\r"]);
  } finally {
    release.resolve();
    try {
      await pending;
    } finally {
      await h.session.kill();
    }
  }
});

test("C-TURN-01 the first native ID corroborates rendered work and preserves its idle ending", async () => {
  const scan = captureClaudeScan();
  const h = await startPromptActivitySession();
  try {
    h.pty.emitData(offerScreen(workingText));
    await h.session.terminal.settled();
    expect(h.session.statusDecisions().at(-1)?.evidence).toBe("rendered_turn_started");
    h.append(user("corroborated", []));
    scan();
    expect(h.session.statusDecisions().at(-1)).toMatchObject({
      from: "running",
      evidence: "transcript_turn_started",
    });
    await h.paint();
    expect(h.session.statusDecisions().at(-1)).toMatchObject({
      to: "ready",
      evidence: "rendered_turn_ended",
    });
  } finally {
    await h.session.kill();
  }
});

test("C-TURN-01 a pending dialog-clearance frame from the outgoing owner cannot arm the successor's idle end", () => {
  const turn = new TurnStateWatcher();
  const facts = (text: string) => readScreenFacts(claudeScreenFactTable, { text, title: "" }).facts;
  const working = facts(workingText);
  const idle = facts(idleText);
  let successorPainted = false;
  turn.arm();
  turn.resetRenderedWorkForNativeStart(() => successorPainted);
  turn.adoptWorkingClearance(working);
  successorPainted = true;
  expect(turn.observe(idle)).toBeUndefined();
  turn.adoptWorkingClearance(working);
  expect(turn.observe(idle)).toBe("ended");
});

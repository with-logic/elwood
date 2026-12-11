/** An authenticated end can overtake the outgoing turn's queued working footer (C-ATTN-10). */

import { afterEach, expect, test, vi } from "vitest";
import { offerScreen, workingText } from "../fixtures/offer-frames.ts";
import { resetFakes } from "./helpers.ts";
import {
  captureClaudeScan,
  startPromptActivitySession,
  user,
} from "./session-user-activity-helpers.ts";

afterEach(resetFakes);

test.each([
  "Stop",
  "StopFailure",
])("%s finishes after working output already received, which cannot reopen the old turn", async (end) => {
  const h = await startPromptActivitySession();
  try {
    await h.submit("ready before the footer paints", "own");
    expect(h.session.status).toBe("running");
    h.session.on("hook", (event) => {
      if (event.hook_event_name === end) h.pty.emitData(offerScreen(workingText));
    });
    await h.hook({ hook_event_name: end, prompt_id: "own" });
    await h.session.terminal.settled();
    expect(h.session.status).toBe("ready");
    const decisions = h.session.statusDecisions().map((decision) => decision.evidence);
    expect(decisions.indexOf("rendered_turn_started")).toBeGreaterThan(
      decisions.indexOf("hook_turn_started"),
    );
    expect(decisions.indexOf("hook_turn_ended")).toBeGreaterThan(
      decisions.indexOf("rendered_turn_started"),
    );
  } finally {
    await h.session.kill();
  }
});

test("C-TURN-01 a transcript interrupt ends after its buffered working repaint", async () => {
  const scan = captureClaudeScan();
  const h = await startPromptActivitySession();
  try {
    await h.submit("active", "own");
    h.append({
      type: "user",
      promptId: "own",
      rowSource: "harness",
      interruptedMessageId: "message",
    });
    h.pty.emitData(offerScreen(workingText));
    scan();
    await h.session.terminal.settled();
    expect(h.session.status).toBe("ready");
    expect(h.session.statusDecisions().at(-1)?.evidence).toBe("transcript_turn_ended");
  } finally {
    vi.restoreAllMocks();
    await h.session.kill();
  }
});

test.each([
  "Stop",
  "StopFailure",
  "transcript interrupt",
])("C-TURN-01 an idle repaint after %s does not release a self-started successor", async (end) => {
  const scan = captureClaudeScan();
  const h = await startPromptActivitySession();
  try {
    await h.submit("first", "first");
    h.pty.emitData(offerScreen(workingText));
    await h.session.terminal.settled();
    if (end === "transcript interrupt") {
      h.append({
        type: "user",
        promptId: "first",
        rowSource: "harness",
        interruptedMessageId: "message",
      });
      scan();
    } else {
      await h.hook({ hook_event_name: end, prompt_id: "first" });
    }
    expect(h.session.status).toBe("ready");

    h.pty.emitData(offerScreen(workingText.replace("Probe Offer", "Still finishing")));
    await h.session.terminal.settled();
    expect(h.session.status).toBe("ready");

    h.append(user("successor", []));
    scan();
    expect(h.session.status).toBe("running");
    await h.paint();
    expect(h.session.status).toBe("running");

    h.pty.emitData(offerScreen(workingText));
    await h.session.terminal.settled();
    await h.paint();
    expect(h.session.status).toBe("ready");
    expect(h.session.statusDecisions().at(-1)?.evidence).toBe("rendered_turn_ended");
  } finally {
    vi.restoreAllMocks();
    await h.session.kill();
  }
});

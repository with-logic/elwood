/** Delayed Claude hook endings settle only the turn that owned the hook at ingress (PRD §5.3). */
import { afterEach, expect, test, vi } from "vitest";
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
  "Stop",
  "StopFailure",
] as const)("C-TURN-01 an in-flight untagged %s cannot finish an autonomous successor", async (eventName) => {
  const scan = captureClaudeScan();
  const { session, hook, submit, append, pty } = await startPromptActivitySession();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const off = session.on(`hook:${eventName}`, async () => {
    entered.resolve();
    await release.promise;
    return undefined;
  });
  let ending: Promise<unknown> | undefined;
  try {
    await submit("first");
    expect(session.status).toBe("running");
    ending = hook({ hook_event_name: eventName, error: "model_not_found" });
    await entered.promise;
    append(user("autonomous", []));
    scan();
    expect(session.statusDecisions().at(-1)).toMatchObject({
      evidence: "transcript_turn_started",
      from: "running",
    });

    const queued = session.sendMessage("after the autonomous turn");
    void queued.catch(() => {});
    const decisionCount = session.statusDecisions().length;
    release.resolve();
    await ending;
    expect(session.statusDecisions().slice(decisionCount)).not.toContainEqual(
      expect.objectContaining({ to: "ready" }),
    );
    expect(session.status).toBe("running");
    expect(pty.writes).toEqual([]);

    off();
    await hook({ hook_event_name: "Stop", prompt_id: "autonomous" });
    await queued;
    expect(pty.writes.at(-1)).toBe("\r");
  } finally {
    release.resolve();
    try {
      await ending;
    } finally {
      await session.kill();
    }
  }
});

test("C-TURN-01 an in-flight untagged Stop keeps its owner through a same-turn guidance hook", async () => {
  const { session, hook, submit } = await startPromptActivitySession();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  session.on("hook:Stop", async () => {
    entered.resolve();
    await release.promise;
    return undefined;
  });
  let ending: Promise<unknown> | undefined;
  try {
    await submit("first", "owner");
    await session.sendGuidance("guidance for the same turn");
    ending = hook({ hook_event_name: "Stop" });
    await entered.promise;
    await submit("guidance for the same turn", "owner");
    release.resolve();
    await ending;
    expect(session.statusDecisions().at(-1)).toMatchObject({
      evidence: "hook_turn_ended",
      from: "running",
      to: "ready",
    });
  } finally {
    release.resolve();
    try {
      await ending;
    } finally {
      await session.kill();
    }
  }
});

test("C-TURN-01 an identified main record binds a blocked turn without reopening its dialog", async () => {
  const scan = captureClaudeScan();
  const { session, hook, submit, append, pty } = await startPromptActivitySession();
  try {
    await submit("first");
    pty.emitData(
      "\x1b[2J\x1b[HDo you want to create elwood.txt?\r\n❯ 1. Yes\r\n  3. No\r\nEsc to cancel",
    );
    await session.terminal.settled();
    expect(session.status).toBe("blocked");
    append(user("owner", []));
    scan();
    expect(session.status).toBe("blocked");
    await hook({ hook_event_name: "Stop", prompt_id: "owner" });
    expect(session.status).toBe("ready");
  } finally {
    await session.kill();
  }
});

/** Arbitrate committed Codex boundaries and delayed screen/Stop fallbacks (PRD §7A.3, C-CODEX-30). */
import { expect, onTestFinished, test, vi } from "vitest";
import { codexTurnIdentity } from "../../src/codex/accepted-turn.ts";
import { onNativeBoundary } from "../../src/core/simple/native-boundary.ts";
import { TurnIdentity } from "../../src/core/simple/turn-identity.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { boundaries, launch } from "./rollout-turns-harness.ts";

const working = tty(capturedFrame("codex-0.174.0/composer/working-70"));
const idle = codexTty(codexComposer);

async function activeTurn() {
  const harness = await launch();
  const { start, end } = boundaries("plain-turn");
  await harness.attach();
  harness.append(start);
  await harness.poll();
  await harness.paint(working);
  const fallback = async (source: "screen" | "Stop") => {
    // The paint helper also advances the fake clock to finish the terminal repaint.
    let observedAt: number | undefined;
    const off = onNativeBoundary(harness.session, () => {
      observedAt = Date.now();
    });
    if (source === "screen") await harness.paint(idle);
    else await harness.stopHook(start.payload.turn_id);
    off();
    if (observedAt === undefined) throw new Error("Expected a native end observation");
    return observedAt;
  };
  return { ...harness, start, end, fallback };
}

test.each([
  "screen",
  "Stop",
] as const)("C-CODEX-30 matching rollout wins one millisecond before the %s fallback", async (source) => {
  const { session, end, append, fallback } = await activeTurn();
  const observedAt = await fallback(source);
  await vi.advanceTimersByTimeAsync(observedAt + 749 - Date.now());
  expect(session.status).toBe("running");
  append(end);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.status).toBe("ready");
  const ends = session
    .statusDecisions()
    .filter((decision) => decision.to === "ready")
    .slice(1);
  expect(ends.map(({ evidence }) => evidence)).toEqual(["rollout_turn_ended"]);
});

test.each([
  ["screen", "rendered_turn_ended"],
  ["Stop", "hook_turn_ended"],
] as const)("C-CODEX-30 %s ends the active turn after the grace period if no record arrives", async (source, expected) => {
  const { session, fallback } = await activeTurn();
  const observedAt = await fallback(source);
  await vi.advanceTimersByTimeAsync(observedAt + 749 - Date.now());
  expect(session.status).toBe("running");
  await vi.advanceTimersByTimeAsync(1);
  expect(session.status).toBe("ready");
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: expected, from: "running", to: "ready" }),
  );
});

test("C-CODEX-30 only the matching accepted turn completes on a deferred rendered boundary", async () => {
  const { session, start, fallback } = await activeTurn();
  const acceptedTurn = (turnId: string) => {
    const identity = new TurnIdentity(session, codexTurnIdentity);
    identity.beforeEnter("hello");
    const submit = { hook_event_name: "UserPromptSubmit", prompt: "hello", turn_id: turnId };
    expect(identity.observe(submit)).toBe(true);
    const done = vi.fn();
    onTestFinished(identity.observeBoundary(vi.fn(), done));
    return done;
  };
  const turnId = start.payload.turn_id;
  const matching = acceptedTurn(turnId);
  const stale = acceptedTurn(boundaries("startup-trust").start.payload.turn_id);
  const observedAt = await fallback("screen");
  const deferred = vi.fn();
  onTestFinished(onNativeBoundary(session, deferred));
  expect(matching).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(observedAt + 750 - Date.now());
  expect(deferred.mock.calls).toEqual([[{ kind: "rendered", turnId }]]);
  expect(matching).toHaveBeenCalledOnce();
  expect(stale).not.toHaveBeenCalled();
});

test("C-CODEX-30 resumed work cancels a rendered idle fallback", async () => {
  const { session, fallback, paint } = await activeTurn();
  await fallback("screen");
  await paint(working);
  await vi.advanceTimersByTimeAsync(800);
  expect(session.status).toBe("running");
  expect(session.statusDecisions().filter(({ to }) => to === "ready")).toHaveLength(1);
});

test("C-CODEX-30 a newer turn read in the timeout's scan supersedes the old fallback", async () => {
  const { session, fallback, append, start, stopHook } = await activeTurn();
  await fallback("screen");
  // Cross the last 250 ms poll inside the grace period. The timeout's own scan reads this start.
  await vi.advanceTimersByTimeAsync(710);
  const newer = boundaries("startup-trust");
  expect(newer.start.payload.turn_id).not.toBe(start.payload.turn_id);
  append(newer.start);
  await vi.advanceTimersByTimeAsync(100);
  expect(session.status).toBe("running");
  await stopHook(start.payload.turn_id);
  await vi.advanceTimersByTimeAsync(800);
  expect(session.status).toBe("running");
  expect(session.statusDecisions().filter(({ to }) => to === "ready")).toHaveLength(1);
  append(newer.end);
  await vi.advanceTimersByTimeAsync(300);
  expect(session.status).toBe("ready");
});

test("C-CODEX-30 stale dialog clearance cannot reopen the new turn's approval", async () => {
  const { session, append, poll, paint, end } = await activeTurn();
  const newer = boundaries("startup-trust");
  await paint(codexCommandApprovalRender);
  expect(session.status).toBe("blocked");
  await paint(idle);
  append(newer.start);
  await poll();
  await paint(codexCommandApprovalRender);
  append(end);
  await vi.advanceTimersByTimeAsync(800);
  expect(session.status).toBe("blocked");
  expect(session.statusDecisions().filter(({ to }) => to === "ready")).toHaveLength(1);
  append(newer.end);
  await poll();
  expect(session.status).toBe("ready");
});

test("C-CODEX-30 a committed end wins while a dismissed approval awaits fallback", async () => {
  const { session, append, poll, paint, end } = await activeTurn();
  await paint(codexCommandApprovalRender);
  expect(session.status).toBe("blocked");
  await paint(idle);
  append(end);
  await poll();
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "rollout_turn_ended", from: "blocked", to: "ready" }),
  );
  expect(session.status).toBe("ready");
});

test("C-CODEX-30 a repeated start and Stop cannot postpone a missing native end", async () => {
  const { session, start, fallback, append, stopHook } = await activeTurn();
  const observedAt = await fallback("Stop");
  append(start);
  await vi.advanceTimersByTimeAsync(500);
  await stopHook(start.payload.turn_id);
  await vi.advanceTimersByTimeAsync(observedAt + 750 - Date.now());
  expect(session.status).toBe("ready");
});

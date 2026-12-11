/** Arbitrate committed Codex boundaries and delayed screen/Stop fallbacks (PRD §7A.3, C-CODEX-30). */
import { expect, test, vi } from "vitest";
import { onNativeBoundary } from "../../src/core/simple/native-boundary.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { ptys } from "./helpers.ts";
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

test.each([
  "hook",
  "screen",
] as const)("C-CODEX-30 a %s-only older turn end holds queued input until the physically submitted prompt finishes", async (source) => {
  const { session, attach, paint, stopHook } = await launch();
  await attach();
  const submitHook = (turnId: string, prompt: string) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      hook_event_name: "UserPromptSubmit",
      session_id: "codex-1",
      turn_id: turnId,
      prompt,
      cwd: session.cwd,
    });
  const prior = session.sendPrompt("original");
  await vi.advanceTimersByTimeAsync(150);
  await prior;
  if (source === "hook") await submitHook("prior", "original");
  else await paint(working);
  const successor = session.sendPrompt("busy");
  await vi.advanceTimersByTimeAsync(150);
  await successor;
  const queued = session.sendMessage("queued");
  if (source === "hook") {
    // A stale Stop for either the confirmed turn or an unrelated turn cannot spend this Enter.
    await stopHook("unrelated");
    await stopHook("prior");
  } else {
    await paint(working);
    await paint(idle);
  }
  await vi.advanceTimersByTimeAsync(150);
  expect(ptys[0]!.writes.join("")).not.toContain("queued");
  expect(session.status).toBe("running");
  if (source === "hook") {
    await submitHook("next", "busy");
    await stopHook("next");
  } else {
    await paint(working);
    await paint(idle);
  }
  await vi.advanceTimersByTimeAsync(150);
  await queued;
  expect(ptys[0]!.writes.join("")).toContain("queued");
});

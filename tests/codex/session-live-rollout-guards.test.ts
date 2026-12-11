/** Replay invalid, delayed, and shutdown boundaries while live Codex status is held. */
import { appendFileSync } from "node:fs";
import { expect, onTestFinished, test, vi } from "vitest";
import { codexTurnIdentity } from "../../src/codex/accepted-turn.ts";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { onNativeBoundary } from "../../src/core/simple/native-boundary.ts";
import { TurnIdentity } from "../../src/core/simple/turn-identity.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { ptys } from "./helpers.ts";
import { boundaries, recordedSuccessor } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";

const a = boundaries("plain-turn");
const b = recordedSuccessor();
const workFrame = tty(capturedFrame("codex-0.174.0/composer/working-70"));
const idleFrame = tty(capturedFrame("codex-0.174.0/composer/idle-70"));

test("C-CODEX-30 a verified root can arm rendering before first readiness without applying live status", async () => {
  const { session } = await launch();
  expect(session).toBeInstanceOf(CodexSessionImpl);
  const live = session as CodexSessionImpl;
  live.observeVerifiedRootStart(a.start.payload.turn_id);
  live.observeLiveRolloutEnd({
    type: "task_complete",
    phase: "end",
    turnId: a.start.payload.turn_id,
  });
  expect(live.statusDecisions().map(({ evidence }) => evidence)).toEqual(["startup_usable"]);
});

test("C-CODEX-30 B's submit keeps A's delayed starts, ends, and Stops from replacing it", async () => {
  const h = await launch();
  await h.attach();
  await h.paint(workFrame);
  await ptys[0]!.dispatchHook(h.session.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    turn_id: b.start.payload.turn_id,
    cwd: h.cwd,
    prompt: "B",
  });
  h.append(a.start, a.end, b.start);
  await h.poll();
  expect(
    h.session.statusDecisions().filter(({ evidence }) => evidence === "rollout_turn_started"),
  ).toHaveLength(1);

  const observed = vi.fn();
  const off = onNativeBoundary(h.session, observed);
  await h.stopHook(a.start.payload.turn_id);
  off();
  h.append(a.end);
  await vi.advanceTimersByTimeAsync(850);
  expect(observed).not.toHaveBeenCalled();
  expect(h.session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual([]);
  h.append(b.end);
  await h.poll();
  expect(h.session.status).toBe("ready");
  const retiredStop = vi.fn();
  onTestFinished(onNativeBoundary(h.session, retiredStop));
  await h.stopHook(b.start.payload.turn_id);
  expect(retiredStop).not.toHaveBeenCalled();
});

test("C-CODEX-30 a rendered ending and Stop cannot bypass a native end with an unread partial successor", async () => {
  const h = await launch();
  await h.attach();
  h.append(a.start);
  await h.poll();
  await h.paint(workFrame);
  const statuses: string[] = [];
  h.session.on("status", ({ status }) => statuses.push(status));
  const queued = h.session.sendMessage("after complete successor");
  void queued.catch(() => {});
  h.append(a.end);
  const partial = JSON.stringify(b.start);
  appendFileSync(h.path, partial);
  await h.poll();
  await h.paint(idleFrame);
  await h.stopHook(a.start.payload.turn_id);
  expect(h.session.status).toBe("running");
  expect(h.session.statusDecisions()).toContainEqual(
    expect.objectContaining({
      evidence: "rendered_turn_ended",
      to: undefined,
      reason: "ignored: the rollout scan has not settled",
    }),
  );
  appendFileSync(h.path, "\n");
  await h.poll();
  expect(statuses).not.toContain("ready");
  expect(ptys[0]!.writes).toEqual([]);
  h.append(b.end);
  await vi.advanceTimersByTimeAsync(600);
  expect(statuses).toContain("ready");
  expect(ptys[0]!.writes).toEqual(["\x1b[200~after complete successor\x1b[201~", "\r"]);
  await queued;
});

test("C-CODEX-30 terminal exit cancels the pending fallback without reading again", async () => {
  const h = await launch();
  await h.attach();
  h.append(a.start);
  await h.poll();
  await h.stopHook(a.start.payload.turn_id);
  expect(h.session).toBeInstanceOf(CodexSessionImpl);
  const scan = vi.spyOn(h.session as CodexSessionImpl, "scanTranscript");
  ptys[0]!.emitExit({ exitCode: 0 });
  await vi.advanceTimersByTimeAsync(850);
  expect(scan).not.toHaveBeenCalled();
  expect(h.session.status).toBe("exited");
});

test("C-CODEX-30 a fallback scan that finds a successor before throwing stays canceled", async () => {
  const h = await launch();
  await h.attach();
  h.append(a.start);
  await h.poll();
  await h.stopHook(a.start.payload.turn_id);
  expect(h.session).toBeInstanceOf(CodexSessionImpl);
  const live = h.session as CodexSessionImpl;
  const originalScan = live.scanTranscript;
  const scan = vi.spyOn(live, "scanTranscript").mockImplementationOnce(() => {
    originalScan();
    throw new Error("scan interrupted after delivering the successor");
  });
  await vi.advanceTimersByTimeAsync(725);
  h.append(b.start);
  await vi.advanceTimersByTimeAsync(500);
  expect(scan).toHaveBeenCalledOnce();
  expect(h.session.status).toBe("running");
  h.append(b.end);
  await h.poll();
  expect(h.session.status).toBe("ready");
});

test("C-CODEX-30 the retired turn IDs are bounded during a sustained live session", async () => {
  const h = await launch();
  await h.attach();
  h.append(a.start);
  for (let index = 0; index < 65; index++) h.append(recordedSuccessor(`later-root-${index}`).start);
  h.append(recordedSuccessor("later-root-64").end);
  await h.poll();
  expect(h.session.status).toBe("ready");

  h.append(a.start);
  await h.poll();
  expect(h.session.status).toBe("running");
});

test("C-CODEX-30 a deferred rendered ending confirms only its accepted turn", async () => {
  const h = await launch();
  await h.attach();
  const accepted = (turnId: string) => {
    const identity = new TurnIdentity(h.session, codexTurnIdentity);
    identity.beforeEnter("queued prompt");
    const submit = {
      hook_event_name: "UserPromptSubmit" as const,
      turn_id: turnId,
      prompt: "queued prompt",
    };
    expect(identity.observe(submit)).toBe(true);
    const done = vi.fn();
    onTestFinished(identity.observeBoundary(vi.fn(), done));
    return done;
  };
  const current = accepted(a.start.payload.turn_id);
  const older = accepted(b.start.payload.turn_id);
  h.append(a.start);
  await h.poll();
  await h.paint(workFrame);
  await h.paint(idleFrame);
  expect(current).not.toHaveBeenCalled();
  expect(older).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(850);
  expect(current).toHaveBeenCalledOnce();
  expect(older).not.toHaveBeenCalled();
});

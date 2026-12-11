/** A delayed Codex Stop cannot end its successor’s submitted turn (C-CODEX-31). */
import { appendFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import type { CodexHookEventFor } from "../../src/codex/hooks/index.ts";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { onNativeBoundary } from "../../src/core/simple/native-boundary.ts";
import type { ElwoodSessionStatus } from "../../src/core/types.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { ptys } from "./helpers.ts";
import { boundaries, recordedSuccessor } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";

test("C-CODEX-31 a stale Stop between B's submit and its verified start cannot retire B", async () => {
  const h = await launch();
  const a = boundaries("plain-turn");
  const b = recordedSuccessor("verified-successor");
  await h.attach();
  await h.paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70")));
  const first = h.session.sendMessage("first");
  void first.catch(() => {});
  await vi.advanceTimersByTimeAsync(400);
  expect(ptys[0]!.writes).toEqual(["\x1b[200~first\x1b[201~", "\r"]);
  await first;
  expect(h.session.status).toBe("running");
  await ptys[0]!.dispatchHook(h.session.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    turn_id: a.start.payload.turn_id,
    prompt: "first",
    cwd: h.cwd,
  } satisfies CodexHookEventFor<"UserPromptSubmit">);
  await h.session.sendKeys("successor\r");
  await ptys[0]!.dispatchHook(h.session.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    turn_id: b.start.payload.turn_id,
    prompt: "successor",
    cwd: h.cwd,
  } satisfies CodexHookEventFor<"UserPromptSubmit">);
  const states: ElwoodSessionStatus[] = [];
  h.session.on("status", ({ status }) => states.push(status));
  const queued = h.session.sendMessage("after B");
  void queued.catch(() => {});
  h.append(a.start);
  await h.poll();
  await h.stopHook(a.start.payload.turn_id);
  expect(h.session.statusDecisions()).toContainEqual(
    expect.objectContaining({
      evidence: "hook_turn_ended",
      to: undefined,
      reason: "ignored: the Stop no longer owns the current Codex submission",
    }),
  );
  await vi.advanceTimersByTimeAsync(850);
  expect(states).not.toContain("ready");
  expect(ptys[0]!.writes).toEqual(["\x1b[200~first\x1b[201~", "\r", "successor\r"]);

  h.append(b.start);
  await h.poll();
  expect(h.session.status).toBe("running");
  expect(states).not.toContain("ready");
  expect(ptys[0]!.writes).toEqual(["\x1b[200~first\x1b[201~", "\r", "successor\r"]);
  h.append(b.end);
  await h.paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70")));
  await vi.advanceTimersByTimeAsync(600);
  expect(states).toContain("ready");
  expect(ptys[0]!.writes).toEqual([
    "\x1b[200~first\x1b[201~",
    "\r",
    "successor\r",
    "\x1b[200~after B\x1b[201~",
    "\r",
  ]);
  await queued;
});

test("C-CODEX-31 a successor in the same scan holds queued input until its end commits", async () => {
  const h = await launch();
  const a = boundaries("plain-turn");
  const b = recordedSuccessor("next-root");
  await h.attach();
  await h.paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70")));
  h.append(a.start);
  await h.poll();
  expect(h.session.status).toBe("running");
  expect(h.session.statusDecisions()).toContainEqual(
    expect.objectContaining({
      evidence: "rollout_turn_started",
      from: "ready",
      to: "running",
    }),
  );
  const queued = h.session.sendMessage("after both");
  void queued.catch(() => {});
  const states: ElwoodSessionStatus[] = [];
  h.session.on("status", ({ status }) => states.push(status));

  h.append(a.end);
  appendFileSync(h.path, JSON.stringify(b.start));
  await h.stopHook(a.start.payload.turn_id);
  await h.poll();
  expect(states).toEqual([]);
  expect(ptys[0]!.writes).toEqual([]);

  appendFileSync(h.path, `\n${JSON.stringify(b.end)}`);
  await h.poll();
  expect(states).toEqual([]);
  expect(ptys[0]!.writes).toEqual([]);

  appendFileSync(h.path, "\n");
  await h.poll();
  await vi.advanceTimersByTimeAsync(600);
  await queued;
  expect(states).toEqual(["ready", "running"]);
  expect(ptys[0]!.writes).toEqual(["\x1b[200~after both\x1b[201~", "\r"]);
});

test("C-CODEX-31 render fallback cannot settle a successor found by its scan", async () => {
  const h = await launch();
  const a = boundaries("plain-turn");
  const b = recordedSuccessor("found-during-render");
  await h.attach();
  h.append(a.start);
  await h.poll();
  await h.paint(codexTty(capturedFrame("codex-0.174.0/composer/working-70")));
  h.append(a.end, b.start);
  await h.paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70")));
  expect(h.session.status).toBe("running");
  expect(h.session.statusDecisions()).toContainEqual(
    expect.objectContaining({
      evidence: "rendered_turn_ended",
      reason: "ignored: a newer Codex submission owns the turn",
    }),
  );
});

test("C-CODEX-31 a Stop result must still own the turn after native boundary observers", async () => {
  const h = await launch();
  const a = boundaries("plain-turn");
  await h.attach();
  h.append(a.start);
  await h.poll();
  const session = h.session;
  if (!(session instanceof CodexSessionImpl)) throw new Error("Expected a Codex session");
  const off = onNativeBoundary(session, () => {
    session.observeVerifiedBoundary({ phase: "start", type: "task_started", turnId: "successor" });
  });
  try {
    await h.stopHook(a.start.payload.turn_id);
    expect(session.status).toBe("running");
    expect(session.statusDecisions()).not.toContainEqual(
      expect.objectContaining({
        evidence: "hook_turn_ended",
        to: "ready",
      }),
    );
  } finally {
    off();
  }
});

test("C-CODEX-31 a repeated raw prompt cannot inherit a verified Enter with no submit echo", async () => {
  const h = await launch();
  const a = boundaries("plain-turn");
  const b = recordedSuccessor("same-prompt-successor");
  await h.attach();
  await h.paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70")));
  const first = h.session.sendMessage("repeat");
  await vi.advanceTimersByTimeAsync(250);
  await first;
  h.append(a.start);
  await h.poll();
  expect(h.session.status).toBe("running");

  await h.session.sendKeys("repeat\r");
  await ptys[0]!.dispatchHook(h.session.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    turn_id: b.start.payload.turn_id,
    prompt: "repeat",
    cwd: h.cwd,
  } satisfies CodexHookEventFor<"UserPromptSubmit">);
  const queued = h.session.sendMessage("after repeat");
  void queued.catch(() => undefined);
  await h.stopHook(a.start.payload.turn_id);
  await vi.advanceTimersByTimeAsync(400);
  expect(h.session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual(["\x1b[200~repeat\x1b[201~", "\r", "repeat\r"]);

  h.append(b.start, b.end);
  await h.poll();
  await vi.advanceTimersByTimeAsync(400);
  await queued;
  expect(ptys[0]!.writes.slice(-2)).toEqual(["\x1b[200~after repeat\x1b[201~", "\r"]);
});

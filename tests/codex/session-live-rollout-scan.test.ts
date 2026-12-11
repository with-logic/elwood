/** Live status settles only after a verified scan delivers its turn records (C-CODEX-30). */
import { appendFileSync } from "node:fs";
import { expect, onTestFinished, test, vi } from "vitest";
import { codexTurnIdentity } from "../../src/codex/accepted-turn.ts";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { isRecord } from "../../src/core/predicates.ts";
import { TurnIdentity } from "../../src/core/simple/turn-identity.ts";
import type { ElwoodSessionStatus } from "../../src/core/types.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { ptys } from "./helpers.ts";
import { boundaries, recordedSuccessor } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";

test("C-CODEX-30 A's end cannot release input when the same scan sees B's start", async () => {
  const h = await launch();
  const a = boundaries("plain-turn");
  const b = recordedSuccessor();
  await h.attach();
  await h.paint(codexTty(codexComposer));
  const states: ElwoodSessionStatus[] = [];
  const statusOnRecord: ElwoodSessionStatus[] = [];
  h.session.on("status", ({ status }) => states.push(status));
  h.session.on("codex:transcript", () => statusOnRecord.push(h.session.status));
  h.append(a.start);
  await h.poll();
  const queued = h.session.sendMessage("after B");
  void queued.catch(() => {});

  h.append(a.end, b.start);
  await h.poll();
  expect(states).toEqual(["running"]);
  expect(statusOnRecord).toEqual(["running", "running", "running"]);
  expect(ptys[0]!.writes).toEqual([]);

  h.append(b.end);
  await vi.advanceTimersByTimeAsync(600);
  expect(states).toEqual(["running", "ready", "running"]);
  expect(ptys[0]!.writes).toEqual(["\x1b[200~after B\x1b[201~", "\r"]);
  await queued;
});

test("C-CODEX-30 a rejected turn delivers failure before its queue advances", async () => {
  const h = await launch();
  const { start, end } = boundaries("rejected-turn");
  await h.attach();
  await h.paint(codexTty(codexComposer));
  h.append(start);
  await h.poll();
  const queued = h.session.sendMessage("after failure");
  void queued.catch(() => {});
  const observed: string[] = [];
  h.session.on("codex:transcript", ({ item }) => {
    if (isRecord(item) && isRecord(item["payload"]))
      Reflect.set(item["payload"], "turn_id", "other");
    observed.push(`transcript:${h.session.status}:${ptys[0]!.writes.length}`);
  });
  h.session.on("activity", ({ kind }) => {
    if (kind === "turn_failure")
      observed.push(`failure:${h.session.status}:${ptys[0]!.writes.length}`);
  });
  h.append(end);
  await vi.advanceTimersByTimeAsync(600);
  expect(observed).toEqual(["transcript:running:0", "failure:running:0"]);
  expect(ptys[0]!.writes).toEqual(["\x1b[200~after failure\x1b[201~", "\r"]);
  await queued;
});

test("C-CODEX-30 an older native end remains held after a successor's physical Enter", async () => {
  const h = await launch();
  const a = boundaries("plain-turn");
  const b = recordedSuccessor();
  await h.attach();
  await h.paint(codexTty(codexComposer));
  h.append(a.start);
  await h.poll();
  const sent = h.session.sendPrompt("physical successor");
  await vi.advanceTimersByTimeAsync(500);
  await sent;
  const entered = ["\x1b[200~physical successor\x1b[201~", "\r"];
  expect(ptys[0]!.writes).toEqual(entered);
  const queued = h.session.sendMessage("after successor");
  void queued.catch(() => {});
  h.append(a.end);
  await h.poll();
  expect(h.session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual(entered);
  h.append(b.start, b.end);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual([...entered, "\x1b[200~after successor\x1b[201~", "\r"]);
  await queued;
});

test("C-CODEX-30 a partial successor keeps a matching native end from settling", async () => {
  const h = await launch();
  const a = boundaries("plain-turn");
  const b = recordedSuccessor();
  await h.attach();
  await h.paint(codexTty(codexComposer));
  h.append(a.start);
  await h.poll();
  await h.paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
  const queued = h.session.sendMessage("after the partial successor");
  void queued.catch(() => {});
  h.append(a.end);
  appendFileSync(h.path, JSON.stringify(b.start));
  await h.poll();
  await h.paint(codexTty(codexComposer));
  expect(h.session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual([]);
  appendFileSync(h.path, "\n");
  await h.poll();
  expect(h.session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual([]);
  h.append(b.end);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual(["\x1b[200~after the partial successor\x1b[201~", "\r"]);
  await queued;
});

test("C-CODEX-30 a root ending before first readiness leaves startup running", async () => {
  const h = await launch();
  expect(h.session).toBeInstanceOf(CodexSessionImpl);
  const live = h.session as CodexSessionImpl;
  const { start } = boundaries("plain-turn");
  live.observeVerifiedRootStart(start.payload.turn_id);
  live.observeLiveRolloutEnd({
    phase: "end",
    type: "task_complete",
    turnId: start.payload.turn_id,
  });
  const verifyEof = vi.fn(() => true);
  live.settleLiveRolloutScan(verifyEof);
  expect(verifyEof).not.toHaveBeenCalled();
  expect(live.statusDecisions().map(({ evidence }) => evidence)).toEqual(["startup_usable"]);
});

test("C-CODEX-30 a matched rollout end waits while an input hold keeps a running session held", async () => {
  const h = await launch();
  const { start, end } = boundaries("plain-turn");
  await h.attach();
  await h.paint(codexTty(codexComposer));
  h.append(start);
  await h.poll();
  expect(h.session).toBeInstanceOf(CodexSessionImpl);
  const live = h.session as CodexSessionImpl;
  live.inputBlocking = true;
  const queued = live.sendMessage("after the input hold");
  void queued.catch(() => {});
  h.append(end);
  await h.poll();
  expect(live.status).toBe("running");
  expect(ptys[0]!.writes).toEqual([]);
  live.inputBlocking = false;
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual(["\x1b[200~after the input hold\x1b[201~", "\r"]);
  await queued;
});

test("C-CODEX-30 the held rendered boundary confirms only its accepted turn after scan settlement", async () => {
  const h = await launch();
  const { start, end } = boundaries("plain-turn");
  await h.attach();
  const accepted = (turnId: string) => {
    const identity = new TurnIdentity(h.session, codexTurnIdentity);
    identity.beforeEnter("root prompt");
    const submit = {
      hook_event_name: "UserPromptSubmit" as const,
      turn_id: turnId,
      prompt: "root prompt",
    };
    expect(identity.observe(submit)).toBe(true);
    const done = vi.fn();
    onTestFinished(identity.observeBoundary(vi.fn(), done));
    return done;
  };
  const current = accepted(start.payload.turn_id);
  const older = accepted("different-root");
  h.append(start);
  await h.poll();
  await h.paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
  h.append(end);
  appendFileSync(h.path, JSON.stringify({ type: "unrelated" }));
  await h.poll();
  await h.paint(codexTty(codexComposer));
  expect(current).not.toHaveBeenCalled();
  expect(older).not.toHaveBeenCalled();

  appendFileSync(h.path, "\n");
  await h.poll();
  expect(current).toHaveBeenCalledOnce();
  expect(older).not.toHaveBeenCalled();
});

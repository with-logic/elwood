/** Live status settles only after a verified scan delivers its turn records (C-CODEX-30). */
import { expect, onTestFinished, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { CodexTranscriptWatcher } from "../../src/codex/transcript/index.ts";
import { isRecord } from "../../src/core/predicates.ts";
import { codexComposer, codexTty } from "../fixtures/trust-composer.ts";
import { ptys } from "./helpers.ts";
import { boundaries, recordedSuccessor } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";

test("C-CODEX-30 A's end cannot release input when the same scan sees B's start", async () => {
  const h = await launch();
  const a = boundaries("plain-turn");
  const b = recordedSuccessor();
  await h.attach();
  await h.paint(codexTty(codexComposer));
  const states: string[] = [];
  const statusOnRecord: string[] = [];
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

test("C-CODEX-30 a thrown fallback scan retries for the same live turn", async () => {
  const h = await launch();
  const { start } = boundaries("esc-interrupt");
  await h.attach();
  await h.paint(codexTty(codexComposer));
  h.append(start);
  await h.poll();
  const queued = h.session.sendMessage("after Stop");
  void queued.catch(() => {});
  await h.stopHook(start.payload.turn_id);
  await vi.advanceTimersByTimeAsync(150);
  await h.stopHook(start.payload.turn_id);
  expect(h.session).toBeInstanceOf(CodexSessionImpl);
  const periodicPoll = vi
    .spyOn(CodexTranscriptWatcher.prototype, "poll")
    .mockImplementation(() => {});
  onTestFinished(() => periodicPoll.mockRestore());
  const scan = vi
    .spyOn(h.session as CodexSessionImpl, "scanTranscript")
    .mockImplementationOnce(() => {
      throw new Error("one failed final scan");
    });

  await vi.advanceTimersByTimeAsync(600);
  expect(scan).toHaveBeenCalledOnce();
  expect(h.session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual([]);

  await vi.advanceTimersByTimeAsync(600);
  expect(scan).toHaveBeenCalledTimes(2);
  expect(h.session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "hook_turn_ended", from: "running", to: "ready" }),
  );
  expect(ptys[0]!.writes).toEqual(["\x1b[200~after Stop\x1b[201~", "\r"]);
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

test("C-CODEX-30 a hook-only turn does not claim the next verified start", async () => {
  const h = await launch();
  await h.attach();
  await ptys[0]!.dispatchHook(h.session.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    turn_id: "hook-only",
    cwd: h.cwd,
    prompt: "first",
  });
  await h.stopHook("hook-only");
  h.append(recordedSuccessor().start);
  await h.poll();
  expect(h.session.status).toBe("running");
});

async function steeredTurn() {
  const h = await launch();
  const { start, end } = boundaries("plain-turn");
  await h.attach();
  await h.paint(codexTty(codexComposer));
  h.append(start);
  await h.poll();
  const submit = (prompt: string, nativeSessionId = "codex-1") =>
    ptys[0]!.dispatchHook(h.session.elwoodSessionId, {
      hook_event_name: "UserPromptSubmit",
      session_id: nativeSessionId,
      turn_id: start.payload.turn_id,
      cwd: h.cwd,
      prompt,
    });
  await submit("original prompt");
  const guidance = h.session.sendGuidance("check one more file", { sendId: "same-turn-guidance" });
  await vi.advanceTimersByTimeAsync(500);
  await guidance;
  return { ...h, submit, end };
}

test("C-API-70 matching guidance under the same verified turn ID preserves rollout completion", async () => {
  const h = await steeredTurn();
  const receipts: string[] = [];
  h.session.on("activity", (activity) => {
    if (activity.kind === "user_message" && activity.agent === "codex" && activity.sendId)
      receipts.push(activity.sendId);
  });
  await h.submit("check one more file");
  expect(receipts).toEqual(["same-turn-guidance"]);

  const queued = h.session.sendMessage("after the steered turn");
  void queued.catch(() => {});
  h.append(h.end);
  await vi.advanceTimersByTimeAsync(600);
  expect(h.session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "rollout_turn_ended", from: "running", to: "ready" }),
  );
  expect(ptys[0]!.writes).toEqual([
    "\x1b[200~check one more file\x1b[201~",
    "\r",
    "\x1b[200~after the steered turn\x1b[201~",
    "\r",
  ]);
  await queued;
});

test("C-API-70 a foreign same-ID echo cannot restore rollout completion authority", async () => {
  const h = await steeredTurn();
  await h.submit("check one more file", "foreign");
  void h.session.sendMessage("held for a confirmed turn").catch(() => {});
  h.append(h.end);
  await vi.advanceTimersByTimeAsync(600);
  expect(h.session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual(["\x1b[200~check one more file\x1b[201~", "\r"]);
});

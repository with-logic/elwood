/** Live status settles only after a verified scan delivers its turn records (C-CODEX-30). */
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { isRecord } from "../../src/core/predicates.ts";
import { codexComposer, codexTty } from "../fixtures/trust-composer.ts";
import { ptys } from "./helpers.ts";
import { recordedSuccessor } from "./rollout-successor.ts";
import { boundaries, launch } from "./rollout-turns-harness.ts";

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

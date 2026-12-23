/**
 * What a finished Codex screen that is waiting for its turn's end record survives: an end that
 * settles late, a repaint, a canceled message, and the next turn (PRD §5.3, C-TURN-02).
 */
import { appendFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { CodexTranscriptWatcher } from "../../src/codex/transcript/index.ts";
import { paste } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { firstPermissionPrompt, idle } from "./permission-turn-harness.ts";
import { interrupted, limitMs, recordedTurn, watchEnds, working } from "./recorded-turn-harness.ts";

test.each([
  "before",
  "after",
])("C-TURN-02 an end read %s the screen, then cut off, does not stop the fallback", async (order) => {
  const h = await recordedTurn();
  if (order === "after") await h.paint(idle);
  h.append(h.aborted);
  appendFileSync(h.path, "{"); // An end applies only once every line after it is complete.
  await h.poll();
  if (order === "before") await h.paint(idle);
  await h.wait(limitMs - 1_000);
  expect(h.events).toEqual(["running"]);
  await h.wait(1_000);
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.lastEnd()).toBe("rendered_turn_ended");
  expect(h.warnings).toEqual(["turn_end_unrecorded"]);
  expect(h.boundaries).toEqual(["rendered"]);
});

test.each([
  ["complete", "rollout_turn_ended", []],
  ["cut off", "rendered_turn_ended", ["turn_end_unrecorded"]],
])("C-TURN-02 C-API-48 a %s record a permission holds past the limit still ends the turn", async (record, evidence, warnings) => {
  const h = await firstPermissionPrompt();
  const seen = watchEnds(h.session);
  const decision = Promise.withResolvers<{ behavior: "allow" }>();
  h.session.on("hook:PermissionRequest", () => decision.promise);
  const permission = h.tool("PermissionRequest", "other"); // Unknown owner: it holds this turn.
  await seen.wait(1);
  await h.submit();
  await h.start();
  await h.paint(working);
  await h.paint(idle);
  h.end();
  if (record === "cut off") appendFileSync(h.path, "{");
  await seen.wait(limitMs);
  const decided = h.session.statusDecisions().length;
  await seen.wait(limitMs);
  expect(h.session.statusDecisions()).toHaveLength(decided); // Each scan does not log a new try.
  expect(h.session.status).toBe("running");
  expect(seen.boundaries).toEqual([]);
  decision.resolve({ behavior: "allow" });
  await permission;
  await seen.wait(1_000);
  expect(h.session.status).toBe("ready");
  expect(seen.lastEnd()).toBe(evidence);
  expect(seen.boundaries).toEqual(["rendered"]);
  expect(seen.warnings).toEqual(warnings);
});

test.each([
  "after the repaint",
  "at the limit once polling has stopped",
])("C-TURN-02 C-API-48 an end recorded during a resize is reported %s", async (when) => {
  const h = await recordedTurn();
  await h.paint(idle);
  h.append(h.aborted);
  await h.session.resize({ cols: 70, rows: 41 });
  await h.wait(250);
  expect(h.session.status).toBe("ready");
  expect(h.boundaries).toEqual([]);
  const isStopped = when !== "after the repaint";
  if (isStopped)
    vi.spyOn(CodexTranscriptWatcher.prototype, "scan").mockImplementationOnce(() => {
      throw new Error("test poll error");
    });
  await h.wait(1_000);
  expect(h.boundaries).toEqual(isStopped ? [] : ["rendered"]);
  await h.wait(limitMs);
  expect(h.boundaries).toEqual(["rendered"]);
});

test("C-TURN-02 a session its own log listener closes starts no wait", async () => {
  const h = await recordedTurn();
  h.append({ type: "event_msg", payload: { type: "agent_message", message: "last words" } });
  h.session.on("codex:transcript", () => void h.session.kill());
  await h.paint(idle);
  await h.wait(1_000);
  expect(vi.getTimerCount()).toBe(0);
  expect(h.warnings).toEqual([]);
});

test("C-TURN-02 C-API-48 a throwing status listener cannot lose a recorded end", async () => {
  const h = await recordedTurn();
  h.session.on("status", ({ status }) => {
    if (status === "ready") throw new Error("listener");
  });
  await h.paint(idle);
  h.append(h.aborted);
  await h.wait(1_000);
  expect(h.lastEnd()).toBe("rollout_turn_ended");
  expect(h.boundaries).toEqual(["rendered"]);
});

test("C-TURN-02 a message canceled before its Enter leaves the wait in place", async () => {
  const h = await recordedTurn();
  await h.paint(idle);
  const cancel = new AbortController();
  const pty = ptys[0]!;
  const write = pty.write.bind(pty);
  vi.spyOn(pty, "write").mockImplementation((data) => {
    write(data);
    if (data === paste("next")) cancel.abort();
  });
  const sent = h.session.sendPrompt("next", { inputTarget: "unchecked", signal: cancel.signal });
  const canceled = expect(sent).rejects.toMatchObject({ code: "submission_aborted" });
  await h.wait(limitMs);
  await canceled;
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.warnings).toEqual(["turn_end_unrecorded"]);
});

test("C-TURN-02 a message sent into the same turn takes back a finished screen", async () => {
  const h = await recordedTurn();
  await h.paint(idle);
  await h.wait(3_000);
  // No scan runs between the Enter and its hook, so only the Enter can take the screen back.
  const scan = vi.spyOn(CodexTranscriptWatcher.prototype, "scan").mockReturnValue(true);
  const sent = h.session.sendPrompt("more", { inputTarget: "unchecked" });
  await h.wait(300);
  await sent;
  await h.submit("more"); // Codex confirms that the running turn took it.
  scan.mockRestore();
  await h.wait(limitMs);
  expect(h.events).toEqual(["running"]);
  expect(h.warnings).toEqual([]);
});

test.each([
  ["during the first one's wait", 3_000, []],
  ["after the screen ended the first one", limitMs, ["turn_end_unrecorded"]],
])("C-TURN-02 a turn that starts %s gets its own five seconds", async (_, startsAfter, earlier) => {
  const h = await recordedTurn();
  await h.paint(idle);
  await h.wait(startsAfter);
  await h.session.sendKeys("next\r");
  await ptys[0]!.dispatchHook(h.session.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    turn_id: "next-root",
    prompt: "next",
    cwd: h.cwd,
  });
  await h.paint(working);
  await h.paint(interrupted);
  await h.wait(limitMs - 1_000);
  expect(h.session.status).toBe("running");
  await h.wait(1_000);
  expect(h.session.status).toBe("ready");
  expect(h.warnings).toEqual([...earlier, "turn_end_unrecorded"]);
});

test("C-TURN-02 closing the session drops the wait", async () => {
  const h = await recordedTurn();
  await h.paint(idle);
  const killed = h.session.kill();
  await h.wait(1_000);
  await killed;
  expect(vi.getTimerCount()).toBe(0);
  expect(h.events).not.toContain("ready");
  expect(h.warnings).toEqual([]);
});

test("C-TURN-02 a throwing status listener cannot undo the fallback", async () => {
  const h = await recordedTurn();
  h.session.on("status", ({ status }) => {
    if (status === "ready") throw new Error("listener");
  });
  await h.paint(idle);
  await h.wait(limitMs);
  expect(h.session.status).toBe("ready");
  expect(h.warnings).toEqual(["turn_end_unrecorded"]);
  expect(h.boundaries).toEqual(["rendered"]);
});

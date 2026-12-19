/** A delivered explicit Enter can share the active Codex root (C-CODEX-31). */
import { expect, test } from "vitest";
import { approvalRequest } from "../helpers/codex-approval-survey.ts";
import { paste } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { recordedSuccessor } from "./rollout-successor-fixture.ts";
import { workingTurn } from "./shared-turn-harness.ts";

const roots = ["verified", "submit_only"] as const;

test.each(roots)("C-CODEX-31 Stop settles without a repaint (%s)", async (initial) => {
  const h = await workingTurn(initial);
  await h.sendAndEcho("follow-up");
  expect(ptys[0]!.writes).toEqual([paste("start"), "\r", paste("follow-up"), "\r"]);
  expect(h.receipts).toMatchObject(
    ["start", "follow-up"].map((sendId) => ({ sendId, outcome: "delivered", turnId: h.turnId })),
  );
  expect(h.events).toEqual(["running"]);
  expect((await h.stopHook(h.turnId)).exitCode).toBe(0);
  expect(h.session.status).toBe("ready");
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running", "ready"]);
});

test("C-CODEX-31 a Stop before the shared echo cannot acquire it during its handler", async () => {
  const h = await workingTurn();
  await h.enter("follow-up");
  const off = h.session.on("hook:Stop", async () => {
    await h.submit("follow-up");
    return undefined;
  });
  await h.stopHook(h.turnId);
  off();
  expect(h.receipts.at(-1)).toMatchObject({ sendId: "follow-up", outcome: "delivered" });
  expect(h.events).toEqual(["running"]);
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running", "ready"]);
});

test("C-CODEX-31 a newer Enter supersedes the shared Stop owner", async () => {
  const h = await workingTurn();
  await h.sendAndEcho("follow-up");
  await h.enter("next");
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running"]);
  await h.submit("next");
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running", "ready"]);
});

test.each(roots)("C-CODEX-31 Stop scans for a successor (%s)", async (initial) => {
  const h = await workingTurn(initial);
  await h.sendAndEcho("follow-up");
  const next = recordedSuccessor();
  h.append(h.root.end, next.start);
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running"]);
  await h.stopHook(next.start.payload.turn_id);
  expect(h.events).toEqual(["running", "ready"]);
});

test("C-CODEX-31 a shared Stop cannot clear a live permission hold", async () => {
  const h = await workingTurn();
  await h.sendAndEcho("follow-up");
  const tool = (hook_event_name: "PermissionRequest" | "PostToolUse") =>
    ptys[0]!.dispatchHook(h.session.elwoodSessionId, {
      ...approvalRequest,
      tool_use_id: "tool-1",
      cwd: h.cwd,
      session_id: "codex-1",
      transcript_path: h.path,
      turn_id: h.turnId,
      hook_event_name,
    });
  expect((await tool("PermissionRequest")).exitCode).toBe(0);
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running"]);
  expect((await tool("PostToolUse")).exitCode).toBe(0);
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running", "ready"]);
});

test("C-CODEX-31 another agent's Stop and a blocked Stop cannot finish the shared prompt", async () => {
  const h = await workingTurn();
  await h.sendAndEcho("follow-up");
  await ptys[0]!.dispatchHook(h.session.elwoodSessionId, {
    hook_event_name: "Stop",
    session_id: "codex-1",
    cwd: h.cwd,
    turn_id: h.turnId,
    agent_id: "child",
    stop_hook_active: false,
  });
  const off = h.session.on("hook:Stop", () => ({ decision: "block", reason: "continue" }));
  await h.stopHook(h.turnId);
  off();
  expect(h.events).toEqual(["running"]);
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running", "ready"]);
});

test("C-CODEX-31 a delayed start cannot replace a shared prompt awaiting its verified start", async () => {
  const h = await workingTurn("submit_only");
  await h.sendAndEcho("follow-up");
  h.append(recordedSuccessor("delayed").start);
  await h.stopHook("delayed");
  expect(h.events).toEqual(["running"]);
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running", "ready"]);
});

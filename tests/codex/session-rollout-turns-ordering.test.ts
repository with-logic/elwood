/** Status belongs to the active Codex conversation and turn across hook and frame races (§7A.3). */
import { expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { ptys } from "./helpers.ts";
import { boundaries, launch } from "./rollout-turns-harness.ts";

const working = tty(capturedFrame("codex-0.174.0/composer/working-70"));
const idle = codexTty(codexComposer);

test("C-CODEX-30 a late spinner cannot restart a turn completed during the frame scan", async () => {
  const { session, append, attach, poll, paint } = await launch();
  const { start, end } = boundaries("plain-turn");
  await attach();
  append(start);
  await poll();
  append(end);
  await paint(working);
  expect(session.status).toBe("ready");
  expect(session.statusDecisions().at(-1)).toMatchObject({
    evidence: "rendered_turn_started",
    to: undefined,
  });
});

test("C-CODEX-30 an idle repaint cannot schedule its fallback against the following rollout turn", async () => {
  const { session, append, attach, poll, paint } = await launch();
  const older = boundaries("plain-turn");
  const newer = boundaries("startup-trust");
  await attach();
  append(older.start);
  await paint(working);
  append(older.end, newer.start);
  await paint(idle);
  await vi.advanceTimersByTimeAsync(800);
  expect(session.status).toBe("running");
  append(newer.end);
  await poll();
  expect(session.status).toBe("ready");
});

test("C-CODEX-30 foreign or retired submit and Stop hooks cannot replace live rollout evidence", async () => {
  const { session, append, attach, poll, cwd, stopHook } = await launch();
  const previous = boundaries("plain-turn");
  const current = boundaries("startup-trust");
  await attach();
  append(previous.start, previous.end, current.start);
  await poll();
  const submit = (native: string, turn: string) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      hook_event_name: "UserPromptSubmit",
      session_id: native,
      turn_id: turn,
      prompt: "hello",
      cwd,
    });
  await submit("codex-1", current.start.payload.turn_id);
  await submit("codex-1", previous.start.payload.turn_id);
  await submit("other-session", "foreign-turn");
  await stopHook(previous.start.payload.turn_id);
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "Stop",
    session_id: "other-session",
    turn_id: current.start.payload.turn_id,
    stop_hook_active: false,
    cwd,
  });
  await vi.advanceTimersByTimeAsync(800);
  expect(session.status).toBe("running");
  append(current.end);
  await poll();
  expect(session.status).toBe("ready");
});

test("C-CODEX-30 exit drains committed records without applying pending readiness or a late fallback", async () => {
  const { session, append, attach, poll, paint } = await launch();
  const { start, end } = boundaries("plain-turn");
  await attach();
  append(start);
  await poll();
  await paint(working);
  await paint(idle);
  const statuses: string[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  append(end);
  ptys[0]!.emitExit({ exitCode: 0 });
  await vi.advanceTimersByTimeAsync(800);
  expect(statuses).toEqual(["exited"]);
});

test("C-HOOK-15 a committed Stop cannot release the input physically submitted inside its callback", async () => {
  const { session, attach, append, poll, stopHook } = await launch();
  const { start, end } = boundaries("plain-turn");
  const newer = boundaries("startup-trust");
  await attach();
  append(start);
  await poll();
  const entered = Promise.withResolvers<void>();
  session.on("hook:Stop", async () => {
    entered.resolve();
    await session.sendPrompt("newer");
    return undefined;
  });
  const warnings: string[] = [];
  session.on("warning", ({ code }) => warnings.push(code));
  const stopping = stopHook(start.payload.turn_id);
  await entered.promise;
  await vi.advanceTimersByTimeAsync(150);
  await stopping;
  await vi.advanceTimersByTimeAsync(4_999);
  expect(warnings).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(warnings).toEqual(["prompt_start_unconfirmed"]);
  const statuses: string[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  append(end);
  await poll();
  expect(statuses).toEqual([]);
  expect(session.status).toBe("running");
  append(newer.start, newer.end);
  await poll();
  expect(statuses).toEqual(["ready"]);
});

test.each([
  "prompt",
  "guidance",
] as const)("C-CODEX-30 a rollout end releases queued input only after the turn that owns a busy %s", async (kind) => {
  const { session, attach, append, poll } = await launch();
  const prior = boundaries("plain-turn");
  const next = boundaries("startup-trust");
  await attach();
  append(prior.start);
  await poll();
  const sent = kind === "prompt" ? session.sendPrompt("busy") : session.sendGuidance("steer");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  const queued = session.sendMessage("queued");
  await vi.advanceTimersByTimeAsync(150);
  expect(ptys[0]!.writes.join("")).not.toContain("queued");
  append(prior.end);
  await poll();
  if (kind === "prompt") {
    expect(session.status).toBe("running");
    expect(ptys[0]!.writes.join("")).not.toContain("queued");
    append(next.start);
    await poll();
    expect(ptys[0]!.writes.join("")).not.toContain("queued");
    append(next.end);
    await poll();
  }
  await vi.advanceTimersByTimeAsync(150);
  await queued;
  expect(ptys[0]!.writes.join("")).toContain("queued");
});

test("C-CODEX-30 the older turn's rendered fallback also holds a physically submitted successor", async () => {
  const { session, attach, append, poll, paint } = await launch();
  const prior = boundaries("plain-turn");
  const next = boundaries("startup-trust");
  await attach();
  append(prior.start);
  await poll();
  const sent = session.sendPrompt("busy");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  await paint(working);
  await paint(idle);
  await vi.advanceTimersByTimeAsync(750);
  expect(session.status).toBe("running");
  expect(session.statusDecisions().at(-1)?.reason).toContain("awaiting the newer prompt");
  append(next.start, next.end);
  await poll();
  expect(session.status).toBe("ready");
});

/** Listener faults during asynchronous Codex turn transitions are contained (§7A.3, C-CODEX-30). */
import { expect, test, vi } from "vitest";
import { SessionLoops } from "../../src/runtime/session/loops.ts";
import { ptys } from "./helpers.ts";
import { boundaries, launch } from "./rollout-turns-harness.ts";

test.each([
  "rollout",
  "fallback",
] as const)("C-CODEX-30 a %s end reports the first status listener failure and preserves ready", async (source) => {
  const { session, attach, append, poll, stopHook } = await launch();
  const { start, end } = boundaries("plain-turn");
  await attach();
  append(start);
  await poll();
  const warnings: unknown[] = [];
  session.on("warning", (warning) => warnings.push(warning));
  const late = Promise.withResolvers<void>();
  // Suppress the unhandled rejection on the broken baseline. Only Elwood can emit the warning.
  void late.promise.catch(() => undefined);
  const off = session.on("status", ({ status }) => (status === "ready" ? late.promise : undefined));
  if (source === "rollout") {
    append(end);
    await poll();
  } else {
    await stopHook(start.payload.turn_id);
    await vi.advanceTimersByTimeAsync(750);
  }
  expect(session.status).toBe("ready");
  late.reject(new Error("private listener failure"));
  await vi.advanceTimersByTimeAsync(0);
  expect(warnings).toEqual([
    expect.objectContaining({ code: "codex_transcript_turn_observer_error" }),
  ]);
  expect(JSON.stringify(warnings)).not.toContain("private listener failure");
  off();
});

test("C-CODEX-30 a throwing status activity listener reports once across rollout turns", async () => {
  const { session, attach, append, poll } = await launch();
  const { start, end } = boundaries("plain-turn");
  await attach();
  const warnings: string[] = [];
  session.on("warning", (event) => {
    warnings.push(event.code);
    throw new Error("private diagnostic failure");
  });
  const off = session.on("activity", (event) => {
    if (event.kind === "status") throw new Error("private activity failure");
  });
  append(start, end);
  await poll();
  expect(session.status).toBe("ready");
  expect(warnings).toEqual(["codex_transcript_turn_observer_error"]);
  off();
});

test("C-CODEX-30 a loop maintenance error releases queued input and reports an observer failure", async () => {
  const { session, attach, append, poll } = await launch();
  const { start, end } = boundaries("plain-turn");
  await attach();
  append(start);
  await poll();
  const warnings: string[] = [];
  session.on("warning", (event) => warnings.push(event.code));
  const sent = session.sendMessage("after the turn");
  void sent.catch(() => undefined);
  using ready = vi.spyOn(SessionLoops.prototype, "ready");
  ready.mockImplementationOnce(() => {
    throw new Error("loop maintenance failed");
  });
  append(end);
  await poll();
  await vi.advanceTimersByTimeAsync(500);
  expect(ptys[0]!.writes).toEqual(["\x1b[200~after the turn\x1b[201~", "\r"]);
  await sent;
  expect(warnings).toEqual(["codex_transcript_turn_observer_error"]);
});

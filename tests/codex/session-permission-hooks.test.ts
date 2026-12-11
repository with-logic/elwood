/** In-turn permission protection is independent of rollout location (C-ATTN-01/02). */
import { afterEach, expect, test, vi } from "vitest";
import { resetFakes, showComposer } from "./helpers.ts";
import { permissionHookReplay } from "./permission-hook-replay.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test.each([
  { name: "missing", fields: {}, expected: undefined },
  { name: "null", fields: { transcript_path: null }, expected: null },
  { name: "malformed", fields: { transcript_path: 42 }, expected: null },
  {
    name: "valid",
    fields: { transcript_path: "/missing/record.jsonl" },
    expected: "/missing/record.jsonl",
  },
])("C-ATTN-01 a $name path holds paste and Enter during caller arbitration", async ({
  fields,
  expected,
}) => {
  const entered = Promise.withResolvers<string | null | undefined>();
  const decision = Promise.withResolvers<{ behavior: "allow" }>();
  const h = await permissionHookReplay((hook) => {
    entered.resolve(hook.transcript_path);
    return decision.promise;
  }, fields);
  const pendingHook = h.dispatch(h.request);
  try {
    expect(await entered.promise).toBe(expected);
    const before = [...h.pty.writes];
    const pending = h.session.sendPrompt("after the decision");
    void pending.catch(() => {});
    await h.session.sendKeys("\u001b[B");
    await vi.advanceTimersByTimeAsync(500);
    expect(h.pty.writes.slice(before.length)).toEqual(["\u001b[B"]);
    decision.resolve({ behavior: "allow" });
    expect((await pendingHook).exitCode).toBe(0);
    await vi.advanceTimersByTimeAsync(500);
    await pending;
    expect(h.pty.writes.slice(before.length)).toEqual([
      "\u001b[B",
      "\u001b[200~after the decision\u001b[201~",
      "\r",
    ]);
  } finally {
    decision.resolve({ behavior: "allow" });
    await pendingHook;
    vi.useRealTimers();
    await h.session.teardown();
  }
});

test("C-ATTN-02 an unrelated Stop cannot clear an approval without a rollout path", async () => {
  const h = await permissionHookReplay();
  try {
    await h.dispatch(h.request);
    expect(h.session.status).toBe("blocked");
    await h.dispatch({ ...h.stop, turn_id: "older" });
    await h.dispatch({ ...h.stop, session_id: "foreign" });
    expect(h.session.status).toBe("blocked");
    const off = h.session.on("hook:Stop", () => ({ decision: "block", reason: "continue" }));
    await h.dispatch(h.stop);
    expect(h.session.status).toBe("blocked");
    off();
    await h.dispatch(h.stop);
    expect(h.session.status).toBe("ready");
  } finally {
    vi.useRealTimers();
    await h.session.teardown();
  }
});

test("C-ATTN-02 an earlier Stop cannot release queued input through a newer undecided request", async () => {
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<{ behavior: "allow" }>();
  const stopping = Promise.withResolvers<void>();
  const finishStop = Promise.withResolvers<undefined>();
  const h = await permissionHookReplay(() => {
    entered.resolve();
    return decision.promise;
  });
  const off = h.session.on("hook:Stop", () => {
    stopping.resolve();
    return finishStop.promise;
  });
  const previous = h.dispatch(h.stop);
  let pendingHook: Promise<unknown> | undefined;
  try {
    await stopping.promise;
    const before = [...h.pty.writes];
    const queued = h.session.sendMessage("after owning Stop");
    void queued.catch(() => {});
    pendingHook = h.dispatch(h.request);
    await entered.promise;
    finishStop.resolve(undefined);
    await previous;
    expect(h.session.status).toBe("running");
    decision.resolve({ behavior: "allow" });
    await pendingHook;
    await vi.advanceTimersByTimeAsync(500);
    expect(h.pty.writes).toEqual(before);
    off();
    await h.dispatch(h.stop);
    showComposer(h.pty);
    await vi.advanceTimersByTimeAsync(1000);
    await queued;
    expect(h.pty.writes.slice(before.length)).toEqual([
      "\u001b[200~after owning Stop\u001b[201~",
      "\r",
    ]);
  } finally {
    finishStop.resolve(undefined);
    decision.resolve({ behavior: "allow" });
    await previous;
    await pendingHook;
    vi.useRealTimers();
    await h.session.teardown();
  }
});

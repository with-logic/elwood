/** In-turn permission protection is independent of rollout location (C-ATTN-01/02). */
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodWarningEvent } from "../../src/core/types.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { resetFakes } from "./helpers.ts";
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
  const warnings: ElwoodWarningEvent[] = [];
  const h = await permissionHookReplay(
    (hook) => {
      entered.resolve(hook.transcript_path);
      return decision.promise;
    },
    fields,
    (session) => {
      session.on("warning", (warning) => warnings.push(warning));
    },
  );
  if (Object.hasOwn(fields, "transcript_path") && typeof fields.transcript_path === "number")
    expect(warnings).toContainEqual(
      expect.objectContaining({
        code: "transcript_read_error",
        lastErrorCode: "EINVAL",
        transcriptPath: "",
      }),
    );
  const pendingHook = h.dispatch(h.request);
  try {
    expect(await entered.promise).toBe(expected);
    const before = [...h.pty.writes];
    const prompt = "after the decision";
    const pending = h.session.sendPrompt(prompt);
    void pending.catch(() => {});
    await h.session.sendKeys("\u001b[B");
    await vi.advanceTimersByTimeAsync(500);
    expect(h.pty.writes.slice(before.length)).toEqual(["\u001b[B"]);
    decision.resolve({ behavior: "allow" });
    expect((await pendingHook).exitCode).toBe(0);
    await vi.advanceTimersByTimeAsync(250);
    h.paintDraft(prompt);
    await vi.advanceTimersByTimeAsync(250);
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
    const attention: { source: string; label: string }[] = [];
    h.session.on("activity", (event) => {
      if (event.kind === "attention") attention.push({ source: event.source, label: event.label });
    });
    await h.dispatch(h.request);
    expect(h.session.status).toBe("blocked");
    h.pty.emitData(codexCommandApprovalRender);
    await vi.advanceTimersByTimeAsync(10);
    await h.session.terminal.settled();
    expect(attention).toEqual([{ source: "hook", label: "codex-approval-dialog" }]);
    h.pty.emitData("\u001b[2J\u001b[H• Working (3s • esc to interrupt)\r\n› ");
    await vi.advanceTimersByTimeAsync(10);
    await h.session.terminal.settled();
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

test.each([
  { persistence: "succeeds", write: undefined },
  {
    persistence: "fails",
    write: () => {
      throw new Error("simulated state write failure");
    },
  },
])("C-ATTN-02 an earlier Stop cannot release a newer permission when persistence $persistence", async ({
  write,
}) => {
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<{ behavior: "allow" }>();
  const stopping = Promise.withResolvers<void>();
  const finishStop = Promise.withResolvers<undefined>();
  const warnings: ElwoodWarningEvent[] = [];
  const h = await permissionHookReplay(
    () => {
      entered.resolve();
      return decision.promise;
    },
    {},
    (session) => {
      if (write) Object.defineProperty(session, "persist", { value: write });
      session.on("warning", (warning) => warnings.push(warning));
    },
  );
  const off = h.session.on("hook:Stop", () => {
    stopping.resolve();
    return finishStop.promise;
  });
  const previous = h.dispatch(h.stop);
  let pendingHook: Promise<unknown> | undefined;
  try {
    await stopping.promise;
    const before = [...h.pty.writes];
    pendingHook = h.dispatch(h.request);
    await entered.promise;
    const queued = h.session.sendMessage("after permission");
    void queued.catch(() => {});
    finishStop.resolve(undefined);
    await previous;
    expect(h.session.status).toBe("running");
    await vi.advanceTimersByTimeAsync(500);
    expect(h.pty.writes).toEqual(before);
    decision.resolve({ behavior: "allow" });
    await pendingHook;
    off();
    h.pty.emitData(emptyComposer("codex"));
    await vi.advanceTimersByTimeAsync(1000);
    await queued;
    expect(h.pty.writes.slice(before.length)).toEqual([
      "\u001b[200~after permission\u001b[201~",
      "\r",
    ]);
    if (write)
      expect(warnings).toContainEqual(
        expect.objectContaining({ code: "hook_observer_failed", phase: "lifecycle" }),
      );
  } finally {
    finishStop.resolve(undefined);
    decision.resolve({ behavior: "allow" });
    await previous;
    await pendingHook;
    vi.useRealTimers();
    await h.session.teardown();
  }
});
test("C-ATTN-02 a rendered interrupt retires an undecided callback before it can publish", async () => {
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<undefined>();
  const h = await permissionHookReplay(() => {
    entered.resolve();
    return decision.promise;
  });
  const pending = h.dispatch(h.request);
  try {
    await entered.promise;
    await h.session.sendKeys("\u001b");
    h.pty.emitData("\u001b[2J\u001b[HConversation interrupted\r\n› ");
    await vi.advanceTimersByTimeAsync(10);
    await h.session.terminal.settled();
    expect(h.session.status).toBe("ready");
    decision.resolve(undefined);
    await pending;
    expect(h.session.status).toBe("ready");
  } finally {
    decision.resolve(undefined);
    await pending;
    vi.useRealTimers();
    await h.session.teardown();
  }
});

/**
 * A Stop's input boundary does not reach the `status` observers of the `ready` it produces:
 * work they schedule may send to the session after that Stop. The Stop's own hook observers,
 * and observers of its `hook_observer_failed`, may not (C-HOOK-04). Coal Harbor rechecks
 * delivery from a timer it starts on `ready`. The timers here are real: fake timers carry no
 * AsyncLocalStorage context, which is how earlier Stop tests missed this.
 */
import { afterEach, expect, test, vi } from "vitest";
import {
  type ClaudeHookEventFor,
  type CodexHookEventFor,
  type ElwoodAgentSession,
  startClaude,
  startCodex,
} from "../../src/index.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";

afterEach(() => {
  claude.resetFakes();
  codex.resetFakes();
});

/** A session one turn in, with a Stop to end that turn and a record of late sends. */
async function afterOneTurn(agent: "claude" | "codex") {
  const helper = agent === "claude" ? claude : codex;
  helper.installFakes();
  const cwd = helper.tempDir();
  const session: ElwoodAgentSession = await (agent === "claude" ? startClaude : startCodex)({
    cwd,
  });
  const pty = helper.ptys[0]!;
  try {
    helper.showComposer(pty);
    await session.sendPrompt("prior turn");
    pty.emitData(emptyComposer(agent));
  } catch (error) {
    await session.teardown();
    throw error;
  }
  const stop =
    agent === "claude"
      ? ({
          hook_event_name: "Stop",
          session_id: "claude-1",
          cwd,
          stop_hook_active: false,
        } satisfies ClaudeHookEventFor<"Stop">)
      : ({
          hook_event_name: "Stop",
          session_id: "codex-1",
          cwd,
          turn_id: "prior-turn",
          stop_hook_active: false,
        } satisfies CodexHookEventFor<"Stop">);
  const outcomes = new Map<string, Promise<unknown>>();
  return {
    session,
    written: () => pty.writes.join(""),
    stop: () => pty.dispatchHook(session.elwoodSessionId, stop),
    /** A callback that sends `<name> send after Stop` and records how that send ends. */
    sendLater: (name: string) => () => {
      const outcome = session.sendMessage(`${name} send after Stop`);
      outcomes.set(
        name,
        outcome.then(
          () => "sent",
          (error: unknown) => error,
        ),
      );
    },
    /** Wait for each named send to start, then for it to end. */
    outcomes: async (...names: string[]) => {
      await vi.waitFor(() => {
        const waiting = names.filter((name) => !outcomes.has(name));
        if (waiting.length > 0) throw new Error(`No send yet from: ${waiting.join(", ")}`);
      });
      return new Map(
        await Promise.all(names.map(async (name) => [name, await outcomes.get(name)] as const)),
      );
    },
  };
}

for (const agent of ["claude", "codex"] as const) {
  test.each([
    "status timer",
    "status Promise chain",
    "status activity timer",
  ] as const)(`C-HOOK-04 ${agent} %s started by a Stop-made ready sends after the Stop`, async (mode) => {
    const run = await afterOneTurn(agent);
    let armed = true;
    const schedule = () => {
      if (!armed) return;
      armed = false;
      if (mode === "status Promise chain")
        void Promise.resolve()
          .then(() => new Promise((resolve) => setTimeout(resolve, 20)))
          .then(run.sendLater("host"));
      else setTimeout(run.sendLater("host"), 20);
    };
    if (mode === "status activity timer")
      run.session.on("activity", (event) => {
        if (event.kind === "status" && event.label === "ready") schedule();
      });
    else
      run.session.on("status", ({ status }) => {
        if (status === "ready") schedule();
      });
    // The control: a hook observer of the same Stop keeps the boundary.
    run.session.on("activity", (event) => {
      if (event.kind === "hook" && event.label === "Stop") setTimeout(run.sendLater("hook"), 20);
    });
    try {
      await run.stop();
      expect(armed).toBe(false);
      const outcomes = await run.outcomes("host", "hook");
      expect(outcomes.get("host")).toBe("sent");
      expect(outcomes.get("hook")).toMatchObject({ code: "wait_timeout" });
      expect(run.written()).toContain("host send after Stop");
      expect(run.written()).not.toContain("hook send after Stop");
    } finally {
      await run.session.teardown();
    }
  });

  test.each([
    "throws",
    "rejects",
  ] as const)(`C-HOOK-04 ${agent} the Stop's hook_observer_failed keeps the boundary when a status listener %s on its ready`, async (mode) => {
    const run = await afterOneTurn(agent);
    let failed = false;
    run.session.on("status", ({ status }) => {
      if (status !== "ready" || failed) return undefined;
      failed = true;
      if (mode === "throws") throw new Error("status listener failed");
      return Promise.reject(new Error("status listener rejected"));
    });
    run.session.on("warning", ({ code }) => {
      if (code === "hook_observer_failed") setTimeout(run.sendLater("warning"), 20);
    });
    try {
      await run.stop();
      expect(failed).toBe(true);
      const outcomes = await run.outcomes("warning");
      expect(outcomes.get("warning")).toMatchObject({ code: "wait_timeout" });
      expect(run.written()).not.toContain("warning send after Stop");
    } finally {
      await run.session.teardown();
    }
  });
}

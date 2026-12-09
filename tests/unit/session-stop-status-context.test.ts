/**
 * A Stop that makes the session ready does not reach its `status` observers. Work they
 * schedule may send to the session after that Stop, while a hook observer's may not
 * (C-HOOK-04). Coal Harbor rechecks delivery from a timer it starts on `ready`. Fake
 * timers do not carry AsyncLocalStorage context, so each host timer here is a real one.
 */
import { afterEach, expect, test, vi } from "vitest";
import { startClaude, startCodex } from "../../src/index.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";

const realSetTimeout = globalThis.setTimeout;
type Listen = {
  on(name: "status", listener: (event: { readonly status: string }) => void): unknown;
  on(
    name: "activity",
    listener: (event: {
      readonly kind: string;
      readonly label: string;
      readonly hookEventName?: string;
    }) => void,
  ): unknown;
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  claude.resetFakes();
  codex.resetFakes();
});

for (const agent of ["claude", "codex"] as const) {
  test.each([
    "status timer",
    "status Promise chain",
    "status activity timer",
  ] as const)(`C-HOOK-04 ${agent} %s started by a Stop-made ready sends after the Stop`, async (mode) => {
    const helper = agent === "claude" ? claude : codex;
    helper.installFakes();
    // biome-ignore lint/complexity/useDateNow: calling the mocked method would recurse.
    vi.spyOn(Date, "now").mockImplementation(() => new Date().getTime());
    const cwd = helper.tempDir();
    const session = await (agent === "claude" ? startClaude : startCodex)({ cwd });
    const events: Listen = session;
    const pty = helper.ptys[0]!;
    const sent = new Map<"host" | "hook", Promise<unknown>>();
    const bothFired = Promise.withResolvers<void>();
    const send = (which: "host" | "hook") => () => {
      const outcome = session.sendMessage(`${which} send after Stop`);
      sent.set(
        which,
        outcome.then(
          () => "sent",
          (error: unknown) => error,
        ),
      );
      if (sent.size === 2) bothFired.resolve();
    };
    try {
      vi.useFakeTimers();
      helper.showComposer(pty);
      const first = session.sendPrompt("prior turn");
      await vi.advanceTimersByTimeAsync(200);
      await first;
      let armed = true;
      const schedule = () => {
        if (!armed) return;
        armed = false;
        if (mode === "status Promise chain")
          void Promise.resolve()
            .then(() => new Promise((resolve) => realSetTimeout(resolve, 20)))
            .then(send("host"));
        else realSetTimeout(send("host"), 20);
      };
      if (mode === "status activity timer")
        events.on("activity", (event) => {
          if (event.kind === "status" && event.label === "ready") schedule();
        });
      else
        events.on("status", (event) => {
          if (event.status === "ready") schedule();
        });
      // The control: a hook observer of the same Stop keeps the boundary.
      events.on("activity", (event) => {
        if (event.kind === "hook" && event.hookEventName === "Stop")
          realSetTimeout(send("hook"), 20);
      });
      await pty.dispatchHook(session.elwoodSessionId, {
        hook_event_name: "Stop",
        session_id: `${agent}-1`,
        cwd,
        turn_id: "prior-turn",
        stop_hook_active: false,
      });
      expect(armed).toBe(false);
      await bothFired.promise;
      await vi.advanceTimersByTimeAsync(200);
      expect(await sent.get("host")).toBe("sent");
      expect(await sent.get("hook")).toMatchObject({ code: "wait_timeout" });
      const written = pty.writes.join("");
      expect(written).toContain("host send after Stop");
      expect(written).not.toContain("hook send after Stop");
    } finally {
      vi.useRealTimers();
      await session.teardown();
    }
  });
}

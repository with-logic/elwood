/** Claude interrupt ownership during and after awaited Enter (PRD §5.3, C-API-38/56). */
import { afterEach, expect, test, vi } from "vitest";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";
import { promptFields } from "./question-turn-helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});

for (const method of ["send", "stream"]) {
  test.each([
    "awaiting",
    "consumed",
    "matched",
    "other",
  ])(`C-API-38 C-API-56 Claude ${method} draft after Enter (%s)`, async (stage) => {
    const { facade, cwd, helper } = createFacadeFixture("claude");
    const session = await facade.start();
    const pty = helper.ptys[0];
    if (!pty) throw new Error("Missing simulated terminal");
    const hooks = nativeHooks("claude", session, cwd, pty);
    let work: Promise<unknown> | undefined;
    try {
      await hooks.ready();
      await expect.poll(() => session.status).toBe("ready");
      vi.useFakeTimers();
      const operation =
        method === "send"
          ? facade.send("first")
          : (async () => {
              for await (const event of facade.stream("first")) void event;
            })();
      work = operation.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(200);
      expect(pty.writes).toEqual(["\x1b[200~first\x1b[201~", "\r"]);
      expect(session.status).toBe("running");
      const interrupted = expect(facade.interrupt({ timeoutMs: 400 })).rejects.toMatchObject({
        code: "interrupt_failed",
      });
      await vi.advanceTimersByTimeAsync(20);
      if (stage !== "awaiting") pty.emitData(emptyComposer("claude"));
      await vi.advanceTimersByTimeAsync(60);
      if (stage === "matched" || stage === "other")
        await hooks.hook({
          hook_event_name: "UserPromptSubmit",
          ...promptFields("p1", stage === "matched" ? "first" : "other"),
        });
      await vi.advanceTimersByTimeAsync(170);
      const escapes = pty.writes.filter((key) => key === "\x1b");
      await vi.advanceTimersByTimeAsync(150);
      await interrupted;
      expect(escapes).toHaveLength(stage === "matched" || stage === "consumed" ? 2 : 1);
    } finally {
      vi.useRealTimers();
      await facade.teardown();
      await work;
    }
  });
}

test.each([
  "retained",
  "consumed",
])("C-API-38 raw draft after physical Enter (%s)", async (stage) => {
  const h = await startPromptActivitySession();
  try {
    await h.session.sendMessage("first");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const interrupted = expect(h.session.interrupt({ timeoutMs: 400 })).rejects.toMatchObject({
      code: "interrupt_failed",
    });
    const empty = emptyComposer("claude");
    const draft = empty.replace(/❯\s+Try "[^"]+"/, "❯ first");
    h.pty.emitData(stage === "retained" ? draft : empty);
    await vi.advanceTimersByTimeAsync(250);
    expect(h.session.status).toBe("running");
    if (stage === "retained") expect(h.session.terminal.snapshot().text).toContain("❯ first");
    const escapes = h.pty.writes.filter((key) => key === "\x1b");
    await vi.advanceTimersByTimeAsync(150);
    await interrupted;
    expect(escapes).toHaveLength(stage === "retained" ? 1 : 2);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

/** Pending raw-start holds compose with existing input and guidance ownership (C-HOOK-11). */
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodWarningEvent } from "../../src/core/types.ts";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { emptyComposer, workingComposer } from "../fixtures/owned-turn/composer.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test.each([
  { label: "idle", frame: emptyComposer("claude"), afterExpiry: "ready" },
  { label: "working", frame: workingComposer("claude"), afterExpiry: "running" },
])("C-HOOK-11 $label dialog clearance preserves pending raw ownership", async ({
  frame,
  afterExpiry,
}) => {
  const h = await startPromptActivitySession();
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    await h.session.sendKeys("draft\r");
    h.pty.emitData(permissionScreen);
    await vi.advanceTimersByTimeAsync(25);
    await h.session.terminal.settled();
    expect(h.session.status).toBe("blocked");
    h.pty.emitData(frame);
    await vi.advanceTimersByTimeAsync(25);
    await h.session.terminal.settled();
    expect(h.session.status).toBe("running");

    await vi.advanceTimersByTimeAsync(2_100);
    expect(h.session.status).toBe(afterExpiry);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("C-HOOK-11 an old guidance reply cannot prolong a verified raw successor's Stop", async () => {
  const h = await startPromptActivitySession();
  const guidance = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let screening: Promise<unknown> | undefined;
  const status = vi.fn();
  h.session.on("status", status);
  h.session.on("hook:UserPromptSubmit", async (event) => {
    if (event.prompt !== "old guidance") return undefined;
    guidance.resolve();
    await release.promise;
    return undefined;
  });
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const first = h.session.sendMessage("first");
    await vi.advanceTimersByTimeAsync(200);
    await first;
    await h.submit("first", "previous");
    screening = h.submit("old guidance", "previous");
    await guidance.promise;
    await h.session.sendKeys("new raw\r");
    await h.submit("new raw", "successor");
    release.resolve();
    await screening;
    await h.hook({ hook_event_name: "Stop", prompt_id: "successor" });
    expect(h.session.status).toBe("ready");
  } finally {
    release.resolve();
    await screening;
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("C-HOOK-11 a predecessor callback finishing after raw acceptance cannot mutate successor readiness", async () => {
  const h = await startPromptActivitySession();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let stop: Promise<unknown> | undefined;
  const off = h.session.on("hook:Stop", async () => {
    entered.resolve();
    await release.promise;
    return undefined;
  });
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const first = h.session.sendMessage("first");
    await vi.advanceTimersByTimeAsync(200);
    await first;
    await h.submit("first", "previous");
    stop = h.hook({ hook_event_name: "Stop", prompt_id: "previous" });
    await entered.promise;
    await h.session.sendKeys("new raw\r");
    await h.submit("new raw", "successor");
    const beforeStop = h.session.statusDecisions().length;
    release.resolve();
    await stop;
    expect(h.session.statusDecisions().slice(beforeStop)).toEqual([]);
    expect(h.session.status).toBe("running");
    off();
    await h.hook({ hook_event_name: "Stop", prompt_id: "successor" });
    expect(h.session.status).toBe("ready");
  } finally {
    release.resolve();
    await stop;
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("C-HOOK-11 an unresolved raw start defers a rendered predecessor ending", async () => {
  const h = await startPromptActivitySession();
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    h.pty.emitData(workingComposer("claude"));
    await vi.advanceTimersByTimeAsync(25);
    expect(h.session.status).toBe("running");
    await h.session.sendKeys("raw\r");
    h.pty.emitData(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(25);
    expect(h.session.statusDecisions().at(-1)).toMatchObject({
      evidence: "rendered_turn_ended",
      to: undefined,
    });
    expect(h.session.status).toBe("running");
    await vi.advanceTimersByTimeAsync(2_100);
    expect(h.session.status).toBe("ready");
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("C-API-72 a throwing listener cannot escape the raw-start expiry timer", async () => {
  const h = await startPromptActivitySession();
  const warnings = vi.fn<(event: ElwoodWarningEvent) => void>();
  h.session.on("warning", warnings);
  h.session.on("status", ({ status }) => {
    if (status === "ready") throw new Error("Private callback detail");
  });
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    h.pty.emitData(workingComposer("claude"));
    await vi.advanceTimersByTimeAsync(25);
    await h.session.sendKeys("raw\r");
    h.pty.emitData(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(25);
    expect(h.session.status).toBe("running");

    await vi.advanceTimersByTimeAsync(2_100);
    expect(h.session.status).toBe("ready");
    expect(warnings.mock.calls.map(([event]) => event.code)).toEqual([
      "raw_start_unconfirmed",
      "frame_observer_failed",
    ]);
    expect(JSON.stringify(warnings.mock.calls)).not.toContain("Private callback detail");
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

/**
 * What a finished Claude screen that is waiting for its turn's end record survives: new work, a
 * queued message, a dialog, a resize, a broken listener or renderer, and a closing session
 * (C-TURN-02).
 */
import assert from "node:assert/strict";
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { limitMs } from "../helpers/watch-ends.ts";
import { resetFakes } from "./helpers.ts";
import { recordedTurn, rows } from "./recorded-turn-harness.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

/** A turn with output on a finished screen that is waiting for the turn's end. */
async function waitingTurn() {
  const h = await recordedTurn();
  h.append(rows.prompt, rows.toolCall);
  await h.finish();
  return h;
}

const escapes = (writes: readonly string[]) => writes.filter((input) => input === "\u001b").length;

test("C-TURN-02 a working frame takes a finished screen back", async () => {
  const h = await waitingTurn();
  await h.wait(limitMs - 1_000);
  await h.work();
  await h.wait(limitMs);
  expect(h.statuses).toEqual([]);
  await h.finish(); // The next finished screen gets its own full wait.
  await h.wait(limitMs - 100);
  expect(h.statuses).toEqual([]);
  h.append(rows.interrupt);
  await h.wait(100);
  expect(h.statuses).toEqual(["ready"]);
  expect(h.warnings).toEqual([]);
});

test("C-TURN-02 a second finished frame does not restart the wait", async () => {
  const h = await waitingTurn();
  await h.wait(limitMs - 1_000);
  await h.finishWithBanner();
  const tries = h.session.statusDecisions().slice(-2);
  expect(tries.every(({ evidence }) => evidence === "rendered_turn_ended")).toBe(true);
  await h.wait(1_000);
  expect(h.warnings).toEqual(["turn_end_unrecorded"]);
});

test("C-TURN-02 the Enter of another message takes a finished screen back", async () => {
  const h = await waitingTurn();
  void h.session.sendMessage("more").catch(() => undefined); // Never confirmed here.
  await h.wait(limitMs * 2);
  expect(h.pty.writes.slice(-2)).toEqual([expect.stringContaining("more"), "\r"]);
  expect(h.statuses).toEqual([]);
  expect(h.warnings).toEqual([]);
});

test("C-TURN-02 a message canceled before its Enter leaves the wait in place", async () => {
  const h = await waitingTurn();
  const cancel = new AbortController();
  const write = h.pty.write.bind(h.pty);
  vi.spyOn(h.pty, "write").mockImplementation((data) => {
    write(data);
    if (String(data).includes("more")) cancel.abort();
  });
  const sent = h.session.sendPrompt("more", { inputTarget: "unchecked", signal: cancel.signal });
  const canceled = expect(sent).rejects.toMatchObject({ code: "submission_aborted" });
  await h.wait(limitMs);
  await canceled;
  expect(h.statuses).toEqual(["ready"]);
  expect(h.warnings).toEqual(["turn_end_unrecorded"]);
});

test.each([
  ["waits", 1],
  ["is still working", 2],
])("C-API-38 while the screen %s an interrupt writes %i Escape", async (state, count) => {
  const h = await waitingTurn();
  if (state !== "waits") await h.work();
  const interrupted = h.session.interrupt();
  await h.wait(400);
  expect(escapes(h.pty.writes)).toBe(count);
  h.append(rows.interrupt);
  if (state !== "waits") await h.finish();
  await h.wait(100);
  await interrupted;
  expect(h.session.status).toBe("ready");
});

test("C-TURN-02 C-API-48 a dialog over a finished screen decides the status, then the end is reported", async () => {
  const h = await waitingTurn();
  await h.paint(permissionScreen);
  expect(h.statuses).toEqual(["blocked"]);
  await h.wait(limitMs * 2);
  expect(h.statuses).toEqual(["blocked"]);
  expect(h.boundaries).toEqual([]);
  await h.finish();
  await h.wait(100);
  expect(h.statuses).toEqual(["blocked", "ready"]);
  expect(h.boundaries).toEqual(["rendered"]);
  expect(h.warnings).toEqual([]);
});

test("C-TURN-02 a turn that works on after a dialog waits for its own end again", async () => {
  const h = await waitingTurn();
  await h.paint(permissionScreen);
  await h.wait(limitMs * 2);
  await h.work();
  expect(h.statuses).toEqual(["blocked", "running"]);
  await h.finish();
  await h.wait(limitMs - 100);
  expect(h.statuses).toEqual(["blocked", "running"]);
  await h.wait(100);
  expect(h.statuses).toEqual(["blocked", "running", "ready"]);
  expect(h.warnings).toEqual(["turn_end_unrecorded"]);
});

test("C-TURN-02 C-API-48 an end recorded during a resize is reported after the repaint", async () => {
  const h = await waitingTurn();
  h.append(rows.interrupt);
  await h.session.resize({ cols: 139, rows: 40 });
  await h.wait(100);
  expect(h.session.status).toBe("ready");
  expect(h.boundaries).toEqual([]);
  await h.finish();
  await h.wait(1_000);
  expect(h.boundaries).toEqual(["rendered"]);
});

test("C-TURN-02 a throwing status listener skips neither the warning nor the report", async () => {
  const h = await waitingTurn();
  h.session.on("status", () => {
    throw new Error("status listener failed");
  });
  await h.wait(limitMs);
  expect(h.session.status).toBe("ready");
  expect(h.warnings).toEqual(["turn_end_unrecorded"]);
  expect(h.boundaries).toEqual(["rendered"]);
});

test("C-TURN-02 a render that fails leaves no screen to report", async () => {
  const h = await waitingTurn();
  assert(h.session instanceof ClaudeSessionImpl);
  vi.spyOn(h.session.terminal.xterm, "write").mockImplementationOnce(() => {
    throw new Error("render failed");
  });
  await h.paint("lost");
  expect(h.session.terminal.renderFailed).toBe(true);
  h.append(rows.interrupt);
  await h.wait(100);
  expect(h.session.status).toBe("ready");
  expect(h.session.renderedEnd.isWaiting).toBe(false);
  expect(h.boundaries).toEqual([]);
});

test("C-TURN-02 an activity listener that breaks the scan is reported, and the limit still ends the turn", async () => {
  const h = await waitingTurn();
  h.session.on("activity", ({ kind }) => {
    if (kind === "assistant_message") throw new Error("activity listener failed");
  });
  h.append(rows.text, rows.interrupt); // Read together, so the interrupt is lost with the text.
  await h.wait(100);
  expect(h.warnings).toEqual(["transcript_poll_stopped"]);
  expect(h.session.status).toBe("running");
  await h.wait(limitMs);
  expect(h.session.status).toBe("ready");
  expect(h.warnings).toEqual(["transcript_poll_stopped", "turn_end_unrecorded"]);
});

test.each([
  ["while the screen waits", false],
  ["from a listener of the scan", true],
])("C-TURN-02 closing the session %s drops the wait", async (_when, isInScan) => {
  const h = await recordedTurn();
  h.append(rows.prompt, rows.text);
  let killed: Promise<void> | undefined;
  const kill = () => {
    killed ??= h.session.kill();
  };
  if (isInScan)
    h.session.on("activity", ({ kind }) => {
      if (kind === "assistant_message") kill();
    });
  await h.finish();
  expect(killed !== undefined).toBe(isInScan);
  kill();
  await h.wait(limitMs * 2);
  await killed;
  expect(h.statuses).toEqual(["killed"]);
  expect(h.boundaries).toEqual([]);
  expect(h.warnings).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});

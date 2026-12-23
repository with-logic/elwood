/**
 * Once a Claude turn has output, Claude's own record ends it and a finished screen waits for that
 * record. A turn with no output ends from the screen at once (PRD §5.3, C-TURN-01/02/04).
 */
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodWarningEvent } from "../../src/index.ts";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { limitMs } from "../helpers/watch-ends.ts";
import { resetFakes } from "./helpers.ts";
import { recordedTurn, rows } from "./recorded-turn-harness.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test.each([
  ["an interrupt", rows.text, rows.interrupt],
  ["an interrupt that names no message", rows.toolCall, rows.unnamedInterrupt],
  ["a tool result cut by the person's stop", rows.toolCall, rows.toolCutByStop],
  ["an API error", rows.toolCall, rows.apiError],
])("C-TURN-02 a finished screen waits for Claude to record %s", async (_name, output, end) => {
  const h = await recordedTurn();
  h.append(rows.prompt, output);
  await h.finish();
  await h.wait(1_000);
  expect(h.session.status).toBe("running");
  expect(h.lastReason()).toBe("ignored: waiting for Claude to record the turn's end");
  h.append(end);
  await h.wait(100); // Sooner than the usual 500 ms poll, so that a stop feels immediate.
  expect(h.statuses).toEqual(["ready"]);
  expect(h.lastEnd()).toBe("rendered_turn_ended");
  expect(h.lastReason()).toBe("applied: running became ready; Claude confirmed its end");
  await h.wait(limitMs * 2);
  expect(h.statuses).toEqual(["ready"]);
  expect(h.boundaries).toEqual(["rendered"]);
  expect(h.warnings).toEqual([]);
});

test.each([
  ["nothing", []],
  ["only the prompt", [rows.prompt]],
  ["only thinking", [rows.prompt, rows.thinking]],
  ["a subagent's text", [rows.prompt, { ...rows.text, isSidechain: true }]],
  ["text that an interrupt already ended", [rows.prompt, rows.text, rows.interrupt]],
])("C-TURN-02 C-TURN-04 with %s in the transcript the screen ends the turn at once", async (_name, records) => {
  const h = await recordedTurn();
  h.append(...records);
  await h.finish();
  expect(h.statuses).toEqual(["ready"]);
  expect(h.lastEnd()).toBe("rendered_turn_ended");
  expect(h.boundaries).toEqual(["rendered"]);
  expect(h.warnings).toEqual([]);
});

test("C-TURN-02 C-TURN-04 a narrow screen's interrupt banner waits for the record too", async () => {
  const composer =
    "\u001b[2J\u001b[HClaude Code v2.1.345\r\n──────────\r\n❯ \r\n──────────\u001b[3;3H";
  const h = await recordedTurn({ initialSize: { cols: 46, rows: 12 } }, composer);
  h.append(rows.prompt, rows.toolCall);
  await h.paint("\u001b[2J\u001b[H  ⎿  Interrupted· What should Claude do \r\n❯ ");
  await h.wait(1_000);
  expect(h.lastReason()).toBe("ignored: waiting for Claude to record the turn's end");
  expect(h.statuses).toEqual([]);
  h.append(rows.interrupt);
  await h.wait(100);
  expect(h.statuses).toEqual(["ready"]);
  expect(h.warnings).toEqual([]);
});

test("C-TURN-02 without a record the screen ends the turn after 5 seconds, with one warning", async () => {
  const h = await recordedTurn();
  const seen: unknown[] = [];
  h.session.on("warning", (warning) => seen.push([h.session.status, warning]));
  h.append(rows.prompt, rows.text);
  await h.finish();
  await h.wait(limitMs - 100);
  expect(h.statuses).toEqual([]);
  await h.wait(100);
  expect(h.statuses).toEqual(["ready"]);
  expect(h.lastReason()).toBe("applied: running became ready; Claude recorded no end in time");
  await h.wait(limitMs * 2);
  expect(h.boundaries).toEqual(["rendered"]);
  const warning = {
    elwoodSessionId: h.session.elwoodSessionId,
    agent: "claude",
    source: "terminal",
    code: "turn_end_unrecorded",
    severity: "warning",
    message:
      "Elwood could not confirm this turn's end from Claude's transcript within 5 seconds, so it ended the turn from the screen.",
    raw: "turn_end_unrecorded",
  } satisfies Extract<ElwoodWarningEvent, { code: "turn_end_unrecorded"; agent: "claude" }>;
  expect(seen).toEqual([["ready", warning]]);
});

test("C-TURN-01 C-TURN-02 Stop ends a turn whose finished screen is waiting", async () => {
  const h = await recordedTurn();
  h.append(rows.prompt, rows.text);
  await h.finish();
  await h.stop();
  expect(h.statuses).toEqual(["ready"]);
  expect(h.lastEnd()).toBe("hook_turn_ended");
  await h.wait(limitMs * 2);
  expect(h.statuses).toEqual(["ready"]);
  expect(h.boundaries).toEqual(["rendered"]);
  expect(h.warnings).toEqual([]);
});

test("C-TURN-02 work that starts from ready owes no end for older output", async () => {
  const h = await recordedTurn();
  h.append(rows.prompt, rows.toolCall);
  await h.finish();
  await h.paint(permissionScreen);
  await h.finish(); // The dialog's own clearance ends this turn, with no record read (C-ATTN-02).
  expect(h.statuses).toEqual(["blocked", "ready"]);
  await h.work(); // `/compact` works without recording a prompt.
  await h.finish();
  expect(h.statuses).toEqual(["blocked", "ready", "running", "ready"]);
  expect(h.warnings).toEqual([]);
});

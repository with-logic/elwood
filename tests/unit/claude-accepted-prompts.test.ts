/** Bounds and uncertain IDs for accepted Claude submits (PRD §6.5, C-HOOK-11). */
import { assert, expect, test } from "vitest";
import { AcceptedPrompts } from "../../src/claude/session/guidance/accepted.ts";

test("C-HOOK-11 unknown or oversized prompt IDs cannot establish a delayed Stop", () => {
  const history = new AcceptedPrompts();
  const first = "😀".repeat(512); // Two UTF-16 code units each, exactly 1,024.
  history.captureSubmit(first)?.(false);
  for (let n = 1; n <= 1023; n++) history.captureSubmit(String(n))?.(false);
  expect(history.isEarlier(first)).toBe(true);
  history.captureSubmit("new")?.(false);
  expect(history.isEarlier(first)).toBe(false);
  const oversized = `${first}x`;
  history.captureSubmit(oversized)?.(false);
  expect(history.isEarlier("new")).toBe(false);
  history.captureSubmit("successor")?.(false);
  expect(history.isEarlier(oversized)).toBe(false);
  expect(history.isEarlier("new")).toBe(true);
});

test("C-HOOK-11 a note for the active prompt cannot overtake its pending successor", () => {
  const history = new AcceptedPrompts();
  history.captureSubmit("p1")?.(false);
  const second = history.captureSubmit("p2");
  const note = history.captureSubmit("p1");
  second?.(false);
  note?.(false);
  expect(history.isEarlier("p1")).toBe(true);
  expect(history.isEarlier("p2")).toBe(false);
});

test("C-HOOK-11 a blocked submit releases its pending ID for a retry without taking over", () => {
  const history = new AcceptedPrompts();
  history.captureSubmit("p1")?.(false);
  const pending = history.captureSubmit("p2");
  assert.isDefined(pending);
  expect(history.captureSubmit("p2")).toBeUndefined();
  pending(true);
  expect(history.captureSubmit("p1")).toBeUndefined();
  expect(history.isEarlier("p2")).toBe(false);
  const retry = history.captureSubmit("p2");
  assert.isDefined(retry);
  retry(false);
  expect(history.isEarlier("p1")).toBe(true);
  expect(history.isEarlier("p2")).toBe(false);
});

test("C-HOOK-11 accepting a pending submit during its own Stop leaves that Stop current", () => {
  const history = new AcceptedPrompts();
  const pending = history.captureSubmit("p1");
  assert.isDefined(pending);
  const earlier = history.captureEarlierStop("p1");
  pending(false);
  expect(earlier(true)).toBe(false);
});

test("C-HOOK-11 an earlier Stop stays stale after the current prompt ends", () => {
  const history = new AcceptedPrompts();
  history.captureSubmit("p1")?.(false);
  history.captureSubmit("p2")?.(false);
  const earlier = history.captureEarlierStop("p1");
  history.end();
  expect(earlier(false)).toBe(true);
});

test("C-HOOK-11 a named Stop becomes stale when its callbacks accept a successor", () => {
  const history = new AcceptedPrompts();
  history.captureSubmit("p1")?.(false);
  const earlier = history.captureEarlierStop("p1");
  history.captureSubmit("p2")?.(false);
  expect(earlier(false)).toBe(true);
});

test("C-HOOK-11 an unnamed Stop needs both a caller write and a newer accepted prompt", () => {
  const history = new AcceptedPrompts();
  history.captureSubmit("p1")?.(false);
  const earlier = history.captureEarlierStop(undefined);
  expect(earlier(true)).toBe(false);
  history.captureSubmit("p2")?.(false);
  expect(earlier(false)).toBe(false);
  expect(earlier(true)).toBe(true);
});

test("C-HOOK-11 a late acceptance refreshes a reused ID without changing the owner", () => {
  const history = new AcceptedPrompts();
  history.captureSubmit("reused")?.(false);
  history.end();
  const delayed = history.captureSubmit("reused");
  history.captureSubmit("next")?.(false);
  delayed?.(false);
  expect(history.isEarlier("reused")).toBe(true);
  for (let n = 1; n <= 1023; n++) history.captureSubmit(String(n))?.(false);
  expect(history.isEarlier("next")).toBe(false);
  expect(history.isEarlier("reused")).toBe(true);
});

test("C-HOOK-11 closing discards accepted and pending IDs even when an answer arrives late", () => {
  const subject = new AcceptedPrompts();
  subject.captureSubmit("first")?.(false);
  const answer = subject.captureSubmit("second");
  subject.dispose();
  const empty = { current: undefined, recent: new Set(), pending: new Set() };
  expect(subject).toMatchObject(empty);
  answer?.(false);
  expect(subject).toMatchObject(empty);
  expect(subject.captureSubmit("third")).toBeUndefined();
});

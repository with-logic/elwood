/** Bounds and uncertain IDs for accepted Claude submits (PRD §6.5, C-HOOK-11). */
import { expect, test } from "vitest";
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

test("C-HOOK-11 answering a pending submit during its Stop leaves guidance eligible", () => {
  const history = new AcceptedPrompts();
  const pending = history.captureSubmit("p1");
  const earlier = history.captureEarlierStop("p1");
  pending?.(false);
  expect(earlier(true)).toBe(false);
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

/** Each accepted hook can confirm at most one released paste (PRD §5.3, §5.7, C-API-77). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { prompt, stop, watched } from "./backstop-input-harness.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("C-API-77 one echo confirms the oldest of two identical pastes and its Stop confirms neither again", async () => {
  const { send, hook, emitWarnings } = watched();
  await send("same");
  vi.advanceTimersByTime(1_000);
  await send("same");
  hook(prompt("same"));
  hook(stop);
  vi.advanceTimersByTime(29_000);
  expect(emitWarnings).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1_000);
  expect(emitWarnings).toHaveBeenCalledOnce();
});

test("C-API-77 one eligible Stop confirms the oldest of two distinct pending pastes", async () => {
  const { send, hook, emitWarnings } = watched();
  await send("first");
  vi.advanceTimersByTime(1_000);
  await send("second");
  hook(stop);
  vi.advanceTimersByTime(29_000);
  expect(emitWarnings).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1_000);
  expect(emitWarnings).toHaveBeenCalledOnce();
});

test("C-API-77 a paste entered after an echo cannot claim that submission's following Stop", async () => {
  const { send, hook, emitWarnings } = watched();
  await send("accepted");
  hook(prompt("accepted"));
  await send("lost");
  hook(stop);
  vi.advanceTimersByTime(30_000);
  expect(emitWarnings).toHaveBeenCalledOnce();
});

test("C-API-77 native submits before any watches reserve only their next Stop", async () => {
  const { send, hook, handlers, emitWarnings } = watched();
  hook(prompt("old one"));
  hook(prompt("old two"));
  await send("new");
  hook(stop);
  expect(handlers.size).toBe(1);
  hook(stop);
  expect(handlers.size).toBe(0);
  vi.advanceTimersByTime(30_000);
  expect(emitWarnings).not.toHaveBeenCalled();
});

test("C-API-77 a second matching echo can confirm the remaining identical paste", async () => {
  const { send, hook, handlers, emitWarnings } = watched();
  await send("same");
  await send("same");
  hook(prompt("same"));
  hook(stop);
  expect(handlers.size).toBe(1);
  hook(prompt("same"));
  expect(handlers.size).toBe(0);
  vi.advanceTimersByTime(30_000);
  expect(emitWarnings).not.toHaveBeenCalled();
});

test("C-API-77 closing with two pending pastes cancels both deadlines and their shared listener", async () => {
  const { send, session, handlers, emitWarnings } = watched();
  await send("first");
  vi.advanceTimersByTime(1_000);
  await send("second");
  expect(handlers.size).toBe(1);
  session.closing.abort();
  expect(handlers.size).toBe(0);
  vi.advanceTimersByTime(30_000);
  expect(emitWarnings).not.toHaveBeenCalled();
});

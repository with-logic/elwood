/** Only previously accepted Claude prompt IDs prove a Stop stale (PRD §6.5, C-HOOK-11). */
import { expect, test } from "vitest";
import { ClaudeAcceptedPromptHistory } from "../../src/claude/session/accepted-prompt-history.ts";
import type { ClaudeEventMap } from "../../src/core/types.ts";
import { TypedEmitter } from "../../src/events/emitter.ts";

test("C-HOOK-11 submit handlers finishing out of order retain the later prompt", () => {
  const history = new ClaudeAcceptedPromptHistory(new TypedEmitter<ClaudeEventMap>());
  const first = history.captureSubmit("first");
  history.captureSubmit("second")();
  first();
  expect(history.isEarlier("first")).toBe(true);
  expect(history.isEarlier("second")).toBe(false);
  history.captureSubmit("first")();
  expect(history.isEarlier("first")).toBe(false);
  history.captureSubmit(undefined)();
  expect(history.isEarlier("second")).toBe(false);
});

test("C-HOOK-11 bounded Stop history retains earlier IDs without inferring unseen ones", () => {
  const history = new ClaudeAcceptedPromptHistory(new TypedEmitter<ClaudeEventMap>());
  const longest = "x".repeat(1_024);
  history.captureSubmit(longest)();
  history.captureSubmit(`${longest}x`)();
  for (let i = 1; i <= 1_025; i++) history.captureSubmit(String(i))();
  expect(history.isEarlier(longest)).toBe(true);
  expect(history.isEarlier(`${longest}x`)).toBe(false);
  expect(history.isEarlier("1023")).toBe(true);
  expect(history.isEarlier("1024")).toBe(false);
});

test("C-HOOK-11 reversed handler completion at capacity preserves arrival order", () => {
  const history = new ClaudeAcceptedPromptHistory(new TypedEmitter<ClaudeEventMap>());
  for (let i = 0; i < 1_023; i++) history.captureSubmit(String(i))();
  const earlier = history.captureSubmit("earlier");
  history.captureSubmit("later")();
  history.captureSubmit("0")();
  earlier();
  expect(history.isEarlier("earlier")).toBe(true);
  history.captureSubmit("next")();
  expect(history.isEarlier("0")).toBe(true);
  expect(history.isEarlier("later")).toBe(false);
});

/** Retain bounded Claude turn identities without allowing a replay on overflow (PRD §5.3). */
import { expect, test } from "vitest";
import { ClaudeNativeTurns } from "../../src/claude/session/native-turns/ownership.ts";

test("C-TURN-01 an old turn ID still cannot establish or end a turn after 65 newer turns", () => {
  const turns = new ClaudeNativeTurns();
  expect(turns.start("old")).toBe(true);
  turns.ended("old");
  for (let i = 0; i < 65; i += 1) {
    const turnId = `turn-${i}`;
    expect(turns.start(turnId)).toBe(true);
    turns.ended(turnId);
  }
  expect(turns.start("old")).toBe(false);
  expect(turns.canAcceptEnd("old")).toBe(false);
});

test("C-TURN-01 native prompt IDs may contain up to 1,024 UTF-8 bytes", () => {
  const turns = new ClaudeNativeTurns();
  expect(turns.start("é".repeat(512))).toBe(true);
  expect(turns.start("é".repeat(513))).toBe(false);
});

test("C-TURN-01 a full history preserves known owners and refuses unknown IDs", () => {
  const turns = new ClaudeNativeTurns();
  for (let i = 1; i < 4_096; i += 1) {
    const turnId = `turn-${i}`;
    expect(turns.start(turnId)).toBe(true);
    turns.ended(turnId);
  }
  expect(turns.start("last")).toBe(true);
  expect(turns.canAcceptEnd("last")).toBe(true);
  expect(turns.canAcceptEnd("unknown", true)).toBe(false);
  turns.ended("last");

  expect(turns.start("unknown")).toBe(false);
  expect(turns.start(undefined)).toBe(false);
  expect(turns.canAcceptEnd("unknown")).toBe(false);
  expect(turns.canAcceptEnd("turn-1")).toBe(false);
  expect(turns.start("turn-1", true)).toBe(false);
  expect(turns.start("last", true)).toBe(true);
  expect(turns.canAcceptEnd("last")).toBe(true);
});

test("C-TURN-01 an unseen ending follows its ID when a scan identifies that same owner", () => {
  const turns = new ClaudeNativeTurns();
  const sameOwner = turns.captureEndOwner("incoming");
  turns.start("incoming");
  expect(sameOwner()).toBe(true);
  turns.ended("incoming");
  turns.start("incoming", true);
  expect(sameOwner()).toBe(false);
});

test("C-TURN-01 only the identified owner's end lets a later tool bind while questions hold readiness", () => {
  const turns = new ClaudeNativeTurns();
  turns.start("old");
  for (const end of [undefined, "unrelated"]) {
    turns.noteEndWithOpenQuestions(end);
    expect(turns.canBindToolTurn).toBe(false);
  }
  turns.noteEndWithOpenQuestions("old");
  expect(turns.canBindToolTurn).toBe(true);
  expect(turns.start("old")).toBe(false);
  expect(turns.start("new")).toBe(true);
  expect(turns.canBindToolTurn).toBe(false);
  expect(turns.canAcceptEnd("old")).toBe(false);
});

test("C-TURN-01 C-HOOK-24 a retired prompt cannot become current again and a held guidance Stop may name a new prompt", () => {
  const turns = new ClaudeNativeTurns();
  expect(turns.start("x".repeat(1025))).toBe(false);
  expect(turns.start("first")).toBe(true);
  expect(turns.currentTurnId).toBe("first");
  expect(turns.canAcceptEnd(undefined)).toBe(true);
  expect(turns.canAcceptEnd("other")).toBe(false);
  turns.holdEnd("first");
  expect(turns.canAcceptEnd("new-guidance", true)).toBe(true);
  expect(turns.start(undefined)).toBe(true);
  expect(turns.currentTurnId).toBe("first");
  turns.ended("first");
  expect(turns.canAcceptEnd("first")).toBe(false);
  expect(turns.start("first")).toBe(false);
  turns.ended("x".repeat(1025));
  expect(turns.currentTurnId).toBeUndefined();
});

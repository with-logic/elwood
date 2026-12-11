/** Distinguish delayed raw Codex starts from evidence for a queued Enter (C-API-31). */
import { expect, test } from "vitest";
import { UnmatchedSubmitStarts } from "../../src/codex/session/unmatched-submit-starts.ts";

test("C-API-31 recent and repeated raw starts cannot confirm a queued Enter", () => {
  const starts = new UnmatchedSubmitStarts();
  starts.remember("raw");
  starts.remember("raw");
  expect(starts.excludesStart("raw")).toBe(true);
  expect(starts.excludesStart("raw")).toBe(true);
  expect(starts.excludesStart("queued")).toBe(false);
});

test("C-API-31 evicting an unread raw start leaves later unmatched starts ambiguous", () => {
  const starts = new UnmatchedSubmitStarts();
  for (let i = 0; i < 65; i++) starts.remember(`raw-${i}`);
  expect(starts.excludesStart("raw-0")).toBe(true);
  expect(starts.excludesStart("unmatched")).toBe(true);
});

test("C-API-31 observed starts can leave bounded history without hiding a new start", () => {
  const starts = new UnmatchedSubmitStarts();
  for (let i = 0; i < 65; i++) {
    const id = `raw-${i}`;
    starts.remember(id);
    expect(starts.excludesStart(id)).toBe(true);
  }
  expect(starts.excludesStart("queued")).toBe(false);
});

test("C-API-31 oversized native IDs cannot be retained or claim a queued start", () => {
  const starts = new UnmatchedSubmitStarts();
  const oversized = "🦉".repeat(65);
  starts.remember(oversized);
  for (let i = 0; i < 64; i++) {
    const id = `observed-${i}`;
    starts.remember(id);
    expect(starts.excludesStart(id)).toBe(true);
  }
  expect(starts.excludesStart(oversized)).toBe(true);
  expect(starts.excludesStart("queued")).toBe(false);
});

test("C-API-31 starts observed before their echoes cannot exhaust unread-start capacity", () => {
  const starts = new UnmatchedSubmitStarts();
  for (let i = 0; i < 65; i++) {
    const id = `start-${i}`;
    expect(starts.excludesStart(id)).toBe(false);
    starts.remember(id);
  }
  expect(starts.excludesStart("later")).toBe(false);
});

/** Codex shared-turn prompt history is bounded and scoped to one complete live turn (C-API-73). */
import { expect, test } from "vitest";
import {
  maxCorrelatedPromptCodeUnits,
  PromptSubmissionDraft,
} from "../../src/runtime/session/prompt-submissions/draft.ts";
import { PromptSubmissionHistory } from "../../src/runtime/session/prompt-submissions/history.ts";

test("shared echo proof stops at its bound and starts fresh only on a new verified root", () => {
  const history = new PromptSubmissionHistory();
  const draft = new PromptSubmissionDraft("text");
  function observe(turnId: string, nativePrompt: string, codexRoot = true) {
    const prior = history.recordTurnId(turnId);
    if (prior !== "new" && prior !== "live") throw new Error("expected a live turn");
    return history.permitsReuse({ turnId, nativePrompt, codexRoot }, prior, draft);
  }
  observe("unknown", "first", false);
  draft.explicitPromptTurnId = "unknown";
  expect(observe("unknown", "second")).toBe(false);
  observe("root", "seed");
  draft.explicitPromptTurnId = "root";
  expect(observe("root", "x".repeat(maxCorrelatedPromptCodeUnits + 1))).toBe(false);
  for (let i = 1; i < 64; i++) expect(observe("root", String(i))).toBe(true);
  expect(observe("root", "overflow")).toBe(false);
  expect(observe("root", "still full")).toBe(false);
  history.endTurn();
  expect(observe("root", "ended")).toBe(false);
  observe("next", "seed");
  draft.explicitPromptTurnId = "next";
  expect(observe("root", "stale")).toBe(false);
  expect(observe("next", "fresh")).toBe(true);
});

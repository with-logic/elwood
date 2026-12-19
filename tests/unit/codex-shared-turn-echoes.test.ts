/** Codex shared-turn prompt history is bounded and scoped to one complete live turn (C-API-73). */
import { expect, test, vi } from "vitest";
import {
  CodexSharedTurnEchoes,
  confirmSharedEnter,
} from "../../src/codex/session/shared-turn-echoes.ts";
import {
  maxCorrelatedPromptCodeUnits,
  PromptSubmissionDraft,
} from "../../src/runtime/session/prompt-submissions/draft.ts";
import { PromptSubmissionHistory } from "../../src/runtime/session/prompt-submissions/history.ts";
import { SubmissionLedger } from "../../src/runtime/session/submission-ledger.ts";

test("a shared root echo cannot confirm a superseded Enter", async () => {
  const submissionLedger = new SubmissionLedger();
  await submissionLedger.forwardEnter(() => {});
  const superseded = submissionLedger.current;
  await submissionLedger.forwardEnter(() => {});
  const acceptance = {
    confirmNative: vi.fn(),
    submitted: vi.fn(),
    accepted: vi.fn(async () => false),
  };
  confirmSharedEnter(
    { submissionLedger },
    new Set([
      {
        acceptance,
        owner: () => superseded,
        priorTurnId: "active",
        requiresNewStart: true,
        normalizedPromptDigest: "matching",
      },
    ]),
    "active",
    "matching",
  );
  expect(acceptance.confirmNative).not.toHaveBeenCalled();
});

test("shared echo proof stops at its bound and starts fresh only on a new verified root", () => {
  const history = new PromptSubmissionHistory();
  const echoes = new CodexSharedTurnEchoes();
  const draft = new PromptSubmissionDraft("text");
  function observe(turnId: string, nativePrompt: string, codexRoot = true) {
    const prior = history.recordTurnId(turnId);
    if (prior !== "new" && prior !== "live") throw new Error("expected a live turn");
    const hook = echoes.submit(
      { turn_id: turnId, session_id: "native", prompt: nativePrompt },
      codexRoot ? "native" : undefined,
    );
    const fresh = hook.recordSharedEcho!(prior === "new", history.runningTurnId);
    return history.permitsReuse(turnId, draft, fresh);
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

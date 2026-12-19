/** A physical first Enter can steer the existing submission (C-HOOK-11/15). */
import { afterEach, describe, expect, test, vi } from "vitest";
import { observeBudgetMs } from "../../src/core/input/abort.ts";
import { SubmissionLedger } from "../../src/runtime/session/submission-ledger.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";
import { claudeWorkingComposer } from "../fixtures/claude-working-composer.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { submissionLedgerFixture } from "../helpers/submission-ledger-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  claude.resetFakes();
  codex.resetFakes();
});

describe.each(["claude", "codex"] as const)("C-HOOK-11 C-HOOK-15 %s steering", (agent) => {
  test.each(["succeeds", "fails"])("preserves the turn when Enter %s", async (outcome) => {
    const { helper, session, pty, stop, echo } = await submissionLedgerFixture(agent);
    try {
      vi.useFakeTimers();
      helper.showComposer(pty);
      const ready = stop("startup");
      await vi.advanceTimersByTimeAsync(200);
      await ready;
      expect(session.status).toBe("ready");
      const ledger = session.submissionLedger;
      const initial = ledger.physicalEnterToken;
      expect(initial).toBeTypeOf("symbol");
      const prompt = session.sendPrompt("begin");
      await vi.advanceTimersByTimeAsync(200);
      await prompt;
      const first = ledger.physicalEnterToken;
      expect(first).not.toBe(initial);
      const accepted = echo("begin", "turn");
      if (agent === "claude")
        pty.emitData(nativeFrameOutput(claudeWorkingComposer("working-empty")));
      await vi.advanceTimersByTimeAsync(0);
      await accepted;
      expect(session.status).toBe("running");
      const owner = ledger.current;
      expect(owner).toBeDefined();
      const fence = ledger.captureCallerWriteFence();
      const write = pty.write.bind(pty);
      const tokens: symbol[] = [];
      vi.spyOn(pty, "write").mockImplementation((data) => {
        if (data === "\r") tokens.push(ledger.physicalEnterToken);
        write(data);
      });
      const fails = outcome === "fails";
      if (fails) pty.failOnWrite = "\r";
      const guidance = session.sendGuidance("keep going");
      const settled = fails ? expect(guidance).rejects.toThrow("terminal disposed") : guidance;
      await vi.advanceTimersByTimeAsync(50);
      expect(pty.writes).toContain("\u001b[200~keep going\u001b[201~");
      expect(ledger.physicalEnterToken).toBe(first);
      await vi.advanceTimersByTimeAsync(150);
      expect(tokens).toHaveLength(1);
      expect(tokens[0]).not.toBe(first);
      expect(tokens[0]).not.toBe(initial);
      expect(ledger.physicalEnterToken).toBe(fails ? first : tokens[0]);
      // Failed writes wait for bounded draft cleanup before rejecting the caller.
      if (fails) await vi.advanceTimersByTimeAsync(observeBudgetMs);
      await settled;
      expect(ledger.physicalEnterToken).toBe(fails ? first : tokens[0]);
      expect(ledger.current).toBe(owner);
      expect(fence()).toBe(fails);
    } finally {
      vi.useRealTimers();
      await session.teardown();
    }
  });
});

test("C-HOOK-11 C-HOOK-15 a rejected first Enter restores the initial token after a native start", async () => {
  const ledger = new SubmissionLedger();
  const initial = ledger.physicalEnterToken;
  const owner = ledger.admitNativeStart(undefined);
  expect(ledger.physicalEnterToken).toBe(initial);
  const write = Promise.withResolvers<void>();
  const pending = ledger.forwardEnter(() => write.promise);
  expect(ledger.physicalEnterToken).not.toBe(initial);
  const failure = new Error("failed Enter");
  write.reject(failure);
  await expect(pending).rejects.toBe(failure);
  expect(ledger.physicalEnterToken).toBe(initial);
  expect(ledger.current).toBe(owner);
  expect(ledger.pendingEnter).toBeUndefined();
});

test("C-HOOK-11 C-HOOK-15 consecutive steering writes have distinct tokens and one owner", async () => {
  const ledger = new SubmissionLedger();
  const owner = ledger.admitNativeStart(undefined);
  expect(owner).toBeDefined();
  await ledger.forwardEnter(() => {}, true);
  const first = ledger.physicalEnterToken;
  expect(ledger.current).toBe(owner);
  await ledger.forwardEnter(() => {}, true);
  const second = ledger.physicalEnterToken;
  expect(second).not.toBe(first);
  expect(ledger.current).toBe(owner);
  const failure = new Error("failed steering Enter");
  await expect(ledger.forwardEnter(() => Promise.reject(failure), true)).rejects.toBe(failure);
  expect(ledger.physicalEnterToken).toBe(second);
  expect(ledger.current).toBe(owner);
});

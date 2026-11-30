/**
 * A host answers a listed Codex update offer with a skip choice through `answerDialog()`,
 * and never with `Update now`. The frames are real standalone Codex 0.172.0 captures
 * (PRD §5.13 "Codex update answers", C-ATTN-13).
 */

import { afterEach, expect, test, vi } from "vitest";
import { firstKeyDelayMs } from "../../src/codex/update-prompt.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { becomeReady, resetFakes } from "./helpers.ts";
import { choice, down, listedOnFakeTimers, outcome } from "./update-answer-fixture.ts";
import {
  closing,
  firstListed,
  openOnFakeTimers,
  skippedComposer,
  summary,
} from "./update-dialog-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test.each([
  ["Skip", "2"],
  ["Skip until next version", "3"],
])("C-ATTN-13 answering %s types its digit and resolves once Codex shows its composer", async (label, digit) => {
  const { session, pty, events, paint, request, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    const settled = vi.fn<(result: string) => void>();
    const answered = answer(label);
    void answered.then(settled);
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(pty.writes).toEqual([down, digit]);
    // The answer is pending and the request stays listed until the banner leaves.
    expect(settled).not.toHaveBeenCalled();
    expect(await session.listDialogs()).toEqual([request]);
    await paint(skippedComposer);
    expect(await answered).toBe("answered");
    expect(await session.listDialogs()).toEqual([]);
    expect(summary(events)).toEqual([
      ["raised", request.id],
      ["closed", request.id, "cleared"],
    ]);
  });
});

/** The boot composer Codex 0.172.0 draws first once it takes a skip, before its configured one. */
const bootComposer = codexTty(capturedFrame("codex-0.172.0/update/start-boot-composer").trimEnd());

test("C-ATTN-13 C-CODEX-27 an answer resolves on the boot composer, and queued input waits for the configured one", async () => {
  const { session, pty, cwd, paint, paintOffer } = await openOnFakeTimers();
  await closing(session, async () => {
    // Codex never takes Elwood's own key, so its skip's retries end with the offer listed.
    await paintOffer();
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs + 6_000);
    const request = await firstListed(session);
    // With readiness settled, only the offer and Codex's repaint after it hold the message.
    await becomeReady(session.elwoodSessionId, cwd);
    const before = pty.writes.length;
    const sent = session.sendMessage("queued during the answer");
    sent.catch(() => {});
    const answered = outcome(session.answerDialog(request.id, choice(request, "Skip").id));
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(pty.writes.slice(before)).toEqual(["2"]);
    await paint(bootComposer);
    expect(await answered).toBe("answered");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pty.writes.slice(before)).toEqual(["2"]);
    await paint(skippedComposer);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pty.writes.slice(before + 1)).toEqual([
      "\u001b[200~queued during the answer\u001b[201~",
      "\r",
    ]);
  });
});

test("C-ATTN-13 Update now and unknown choices are refused before any key", async () => {
  const { session, pty, request, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    expect(await answer("Update now")).toBe("invalid_dialog_answer");
    expect(await outcome(session.answerDialog(request.id, "no-such-choice"))).toBe(
      "invalid_dialog_answer",
    );
    expect(await answer("Skip", { timeoutMs: 0 })).toBe("invalid_dialog_answer");
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs * 2);
    expect(pty.writes).toEqual([down]);
    expect(await session.listDialogs()).toEqual([request]);
  });
});

test("C-ATTN-13 a second answer is busy, and an aborted signal ends the first before its key", async () => {
  const { session, pty, request, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    expect(await answer("Skip", { signal: AbortSignal.abort() })).toBe("aborted");
    const controller = new AbortController();
    const first = answer("Skip", { signal: controller.signal });
    expect(await answer("Skip")).toBe("busy");
    controller.abort();
    expect(await first).toBe("aborted");
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs * 2);
    expect(pty.writes).toEqual([down]);
    expect(await session.listDialogs()).toEqual([request]);
  });
});

test("C-ATTN-13 raw caller input or closing the session ends a pending answer", async () => {
  const { session, pty, answer } = await listedOnFakeTimers();
  const typed = answer("Skip");
  await session.sendKeys(down);
  expect(await typed).toBe("aborted");
  const closed = answer("Skip");
  await session.stop();
  expect(await closed).toBe("aborted");
  expect(pty.writes).toEqual([down, down]);
});

test("C-ATTN-13 a request that has closed is not found", async () => {
  const { session, paint, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    await paint(skippedComposer);
    expect(await session.listDialogs()).toEqual([]);
    expect(await answer("Skip")).toBe("dialog_not_found");
  });
});

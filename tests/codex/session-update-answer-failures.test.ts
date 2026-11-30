/**
 * How a host's answer to a listed Codex update offer fails, by category, and why Elwood's
 * own skip stays out of an appearance a host has answered. The frames are real standalone
 * Codex 0.172.0 captures (PRD §5.13 "Codex update answers", C-ATTN-13).
 */

import { afterEach, expect, test, vi } from "vitest";
import { firstKeyDelayMs } from "../../src/codex/update-prompt.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { resetFakes } from "./helpers.ts";
import {
  answerFailed,
  choice,
  down,
  listedOnFakeTimers,
  outcome,
} from "./update-answer-fixture.ts";
import {
  closing,
  firstListed,
  newerOffer,
  offer,
  openOnFakeTimers,
  skippedComposer,
} from "./update-dialog-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test("C-ATTN-13 a deadline before the key is a frame failure, and Elwood's skip does not resume", async () => {
  const { session, pty, request, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    const answered = answer("Skip", { timeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    expect(await answered).toEqual(answerFailed("frame"));
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs + 5_000);
    expect(pty.writes).toEqual([down]);
    expect(await session.listDialogs()).toEqual([request]);
  });
});

test.each([
  // The deadline comes before the skip's retries end, which is 5 s after its first key.
  ["the deadline", { timeoutMs: 2_000 }, 2_000],
  ["the skip's retries", undefined, firstKeyDelayMs + 5_500],
])("C-ATTN-13 a key Codex does not take within %s fails native acceptance", async (_, options, ms) => {
  const { session, pty, request, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    const answered = answer("Skip", options);
    await vi.advanceTimersByTimeAsync(ms);
    expect(await answered).toEqual(answerFailed("native_acceptance"));
    expect(pty.writes).toEqual([down, "2"]);
    expect(await session.listDialogs()).toEqual([request]);
  });
});

test("C-ATTN-13 a different offer before the key is a frame failure", async () => {
  const { session, pty, paintOffer, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    const answered = answer("Skip");
    await paintOffer(newerOffer);
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(await answered).toEqual(answerFailed("frame"));
    expect(pty.writes).toEqual([down]);
  });
});

test("C-ATTN-13 a key write that fails is a terminal write failure", async () => {
  const { session, pty, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    vi.spyOn(pty, "write").mockImplementation(() => {
      throw new Error("write failed");
    });
    const answered = answer("Skip");
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(await answered).toEqual(answerFailed("terminal_write"));
  });
});

test("C-ATTN-13 after a failed answer, Elwood's skip does not resume on that appearance", async () => {
  const { session, pty, paintOffer } = await openOnFakeTimers();
  await closing(session, async () => {
    await paintOffer();
    // Codex never takes Elwood's key, so its retries end and the offer is listed.
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs + 5_500);
    const request = await firstListed(session);
    const write = vi.spyOn(pty, "write").mockImplementation(() => {
      throw new Error("write failed");
    });
    const answered = outcome(session.answerDialog(request.id, choice(request, "Skip").id));
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(await answered).toEqual(answerFailed("terminal_write"));
    write.mockRestore();
    // Codex draws the same offer again: the appearance is still the host's.
    await paintOffer();
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs + 5_500);
    expect(pty.writes).toEqual(["2"]);
    expect(await session.listDialogs()).toEqual([request]);
  });
});

test("C-ATTN-13 Elwood's skip stays out of an offer a host is answering, after its own failed", async () => {
  const { session, pty, paint, paintOffer } = await openOnFakeTimers();
  await closing(session, async () => {
    const write = vi.spyOn(pty, "write").mockImplementationOnce(() => {
      throw new Error("write failed");
    });
    await paintOffer();
    // Elwood's own key fails, which frees the appearance for a later skip, so it is listed.
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    const request = await firstListed(session);
    write.mockRestore();
    const answered = outcome(session.answerDialog(request.id, choice(request, "Skip").id));
    // Codex redraws the offer while the answer waits for its first key.
    await paintOffer();
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs * 2);
    expect(pty.writes).toEqual(["2"]);
    await paint(skippedComposer);
    expect(await answered).toBe("answered");
  });
});

test("C-ATTN-13 a choice the drawn offer no longer shows cannot be answered", async () => {
  const { session, pty, request, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    // Unsettled output keeps the request listed while Codex draws the offer without that row.
    const withoutRow = offer.replace(/\n[^\n]*3\. Skip until next version[^\n]*/, "");
    pty.emitData(`\u001b[?2026h\u001b[2J\u001b[H${tty(withoutRow)}\u001b[?25l`);
    await vi.advanceTimersByTimeAsync(50);
    expect(await session.listDialogs()).toEqual([request]);
    // Refused at once: no attempt waits out the first-key delay for a choice not drawn.
    const answered = answer("Skip until next version");
    await vi.advanceTimersByTimeAsync(0);
    expect(await Promise.race([answered, Promise.resolve("pending")])).toEqual(
      answerFailed("frame"),
    );
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(pty.writes).toEqual([down]);
  });
});

test("C-ATTN-13 a frame that no longer draws the offer's choices cannot be answered", async () => {
  const { session, pty, request, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    // Unsettled output keeps the request listed while the frame shows the banner alone.
    pty.emitData(`\u001b[?2026h\u001b[2J\u001b[H${offer.split("\n").slice(0, 3).join("\r\n")}`);
    await vi.advanceTimersByTimeAsync(50);
    expect(await session.listDialogs()).toEqual([request]);
    expect(await answer("Skip")).toEqual(answerFailed("frame"));
    expect(pty.writes).toEqual([down]);
  });
});

test("C-ATTN-13 an offer whose choices cannot be read cannot be answered", async () => {
  const { session, pty, request, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    // A numbered row above the banner leaves the offer on screen with no rows Elwood trusts.
    const unreadable = `1. Earlier output\n${offer}`;
    pty.emitData(`\u001b[?2026h\u001b[2J\u001b[H${tty(unreadable)}\u001b[?25l`);
    await vi.advanceTimersByTimeAsync(50);
    expect(await session.listDialogs()).toEqual([request]);
    // Refused at once, not after the first-key delay finds no row it can type.
    const answered = answer("Skip");
    await vi.advanceTimersByTimeAsync(0);
    expect(await Promise.race([answered, Promise.resolve("pending")])).toEqual(
      answerFailed("frame"),
    );
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(pty.writes).toEqual([down]);
  });
});

/** Native offer and draw evidence for structured Codex answers (PRD §5.13, C-ATTN-13). */

import { afterEach, expect, test, vi } from "vitest";
import { firstKeyDelayMs } from "../../src/codex/update-prompt.ts";
import { codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { resetFakes } from "./helpers.ts";
import { answerFailed, down, listedOnFakeTimers, outcome } from "./update-answer-fixture.ts";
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

test("C-ATTN-13 an old request cannot skip a replacement drawn before synchronization ends", async () => {
  const { session, pty, request, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    pty.emitData(`\u001b[?2026h\u001b[2J\u001b[H${tty(newerOffer)}\u001b[?25l`);
    await vi.advanceTimersByTimeAsync(50);
    expect(await session.listDialogs()).toEqual([request]);
    const answered = answer("Skip");
    pty.emitData("\u001b[?2026l");
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs * 2);
    expect(pty.writes).toEqual([down]);
    expect(await answered).toEqual(answerFailed("frame"));
  });
});

test("C-ATTN-13 a choice ID selects its original digit even if labels repeat", async () => {
  const { session, pty, paintOffer, paint } = await openOnFakeTimers();
  await closing(session, async () => {
    await paintOffer(offer.replace("Skip until next version", "Skip"));
    await session.sendKeys(down);
    const request = await firstListed(session);
    const repeated = request.choices.filter(({ label }) => label === "Skip");
    expect(repeated).toHaveLength(2);
    const answered = outcome(session.answerDialog(request.id, repeated[1]!.id));
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(pty.writes).toEqual([down, "3"]);
    await paint(skippedComposer);
    expect(await answered).toBe("answered");
  });
});

type AnswerSession = Awaited<ReturnType<typeof listedOnFakeTimers>>;

const evidenceChanges: readonly {
  readonly name: string;
  readonly run: (opening: AnswerSession) => Promise<void>;
}[] = [
  {
    name: "host write",
    async run({ session }) {
      await Promise.all([
        session.terminal.writeOutput("\u001b[?25l"),
        vi.advanceTimersByTimeAsync(firstKeyDelayMs),
      ]);
    },
  },
  {
    name: "synchronized draw",
    async run({ pty }) {
      pty.emitData("\u001b[?2026h");
      await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    },
  },
];

test.each(
  evidenceChanges,
)("C-ATTN-13 a $name that leaves the text intact cannot authorize a pending key", async ({
  run,
}) => {
  const opened = await listedOnFakeTimers();
  const { session, pty, answer } = opened;
  await closing(session, async () => {
    const answered = answer("Skip");
    await run(opened);
    expect(pty.writes).toEqual([down]);
    expect(await answered).toEqual(answerFailed("frame"));
  });
});

test("C-ATTN-13 a boot composer inside a synchronized repaint cannot confirm an answer", async () => {
  const { session, pty, paint, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    const settled = vi.fn();
    const answered = answer("Skip");
    void answered.then(settled);
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(pty.writes).toEqual([down, "2"]);
    const boot = codexTty(capturedFrame("codex-0.172.0/update/start-boot-composer").trimEnd());
    await paint(`\u001b[?2026h${boot}`);
    expect(settled).not.toHaveBeenCalled();
    await paint(`\u001b[?2026l${skippedComposer}`);
    expect(await answered).toBe("answered");
  });
});

test("C-ATTN-13 a redraw starts a fresh first-key wait", async () => {
  const { session, pty, paintOffer, paint, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    const answered = answer("Skip");
    await vi.advanceTimersByTimeAsync(400);
    await paintOffer();
    await vi.advanceTimersByTimeAsync(100);
    expect(pty.writes).toEqual([down]);
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(pty.writes).toEqual([down, "2"]);
    await paint(skippedComposer);
    expect(await answered).toBe("answered");
  });
});

test("C-ATTN-13 an overdue deadline vetoes the key even while its timer is waiting", async () => {
  const { session, pty, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    const answered = answer("Skip", { timeoutMs: 600 });
    const overdue = performance.now() + 601;
    const clock = vi.spyOn(performance, "now").mockReturnValue(overdue);
    try {
      // Let the earlier first-key timer run before the overdue deadline timer.
      await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
      expect(pty.writes).toEqual([down]);
      expect(await answered).toEqual(answerFailed("frame"));
    } finally {
      clock.mockRestore();
    }
  });
});

test("C-ATTN-13 a replacement after a key is a frame failure and receives no retry", async () => {
  const { session, pty, paintOffer, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    const answered = answer("Skip");
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(pty.writes).toEqual([down, "2"]);
    await paintOffer(newerOffer);
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(await answered).toEqual(answerFailed("frame"));
    expect(pty.writes).toEqual([down, "2"]);
  });
});

test("C-ATTN-13 changes to the listed offer text veto a pending key with the same choices", async () => {
  const { session, pty, paintOffer, answer } = await listedOnFakeTimers();
  await closing(session, async () => {
    const answered = answer("Skip");
    const withoutNotes = offer.split("\n").filter((line) => !line.includes("Release notes:"));
    await paintOffer(withoutNotes.join("\n"));
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(await answered).toEqual(answerFailed("frame"));
    expect(pty.writes).toEqual([down]);
  });
});

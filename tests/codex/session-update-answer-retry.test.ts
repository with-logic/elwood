/** A fresh native draw must authorize every structured update key (PRD §5.13, C-ATTN-13). */
import { afterEach, expect, test, vi } from "vitest";
import { firstKeyDelayMs } from "../../src/codex/update-prompt.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import type { FakePty } from "../helpers/fake-pty.ts";
import { resetFakes } from "./helpers.ts";
import { answerFailed, down, listedOnFakeTimers, outcome } from "./update-answer-fixture.ts";
import { closing, skippedComposer } from "./update-dialog-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

const interimOutput: readonly {
  readonly name: string;
  readonly emit: (pty: FakePty) => void;
}[] = [
  { name: "no PTY output", emit: () => {} },
  { name: "control-only PTY output", emit: (pty) => pty.emitData("\u001b[?25l") },
];

test.each(
  interimOutput,
)("C-ATTN-13 a new API attempt after $name cannot reuse the previous key's draw", async ({
  emit,
}) => {
  const { session, pty, answer, paint, paintOffer } = await listedOnFakeTimers();
  await closing(session, async () => {
    const timeoutMs = firstKeyDelayMs + 200;
    const first = answer("Skip", { timeoutMs });
    await vi.advanceTimersByTimeAsync(timeoutMs);
    expect(await first).toEqual(answerFailed("native_acceptance"));
    expect(pty.writes).toEqual([down, "2"]);
    emit(pty);
    await vi.advanceTimersByTimeAsync(50);

    const stale = answer("Skip", { timeoutMs });
    await vi.advanceTimersByTimeAsync(timeoutMs);
    expect(pty.writes).toEqual([down, "2"]);
    expect(await stale).toEqual(answerFailed("frame"));

    await paintOffer();
    const redrawn = answer("Skip");
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(pty.writes).toEqual([down, "2", "2"]);
    await paint(skippedComposer);
    expect(await redrawn).toBe("answered");
  });
});

test("C-ATTN-13 a pending answer retries on a fresh native draw of the same offer", async () => {
  const { session, pty, answer, paint, paintOffer } = await listedOnFakeTimers();
  await closing(session, async () => {
    const answered = answer("Skip");
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs + 300);
    expect(pty.writes).toEqual([down, "2"]);
    await paintOffer();
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs + 300);
    expect(pty.writes).toEqual([down, "2", "2"]);
    await paint(skippedComposer);
    expect(await answered).toBe("answered");
  });
});

test("C-ATTN-13 an interim native redraw preserves busy after the listed request closes", async () => {
  const { session, pty, answer, paint } = await listedOnFakeTimers();
  await closing(session, async () => {
    const pending = answer("Skip");
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(pty.writes).toEqual([down, "2"]);
    const partial = capturedFrame("codex-0.172.0/update/start-boot-partial").trimEnd();
    await paint(codexTty(partial));
    expect(await session.listDialogs()).toEqual([]);
    expect(await outcome(session.answerDialog("unlisted", "unknown"))).toEqual({
      code: "dialog_not_found",
    });
    expect(await answer("Skip")).toEqual(answerFailed("busy"));
    await paint(skippedComposer);
    expect(await pending).toBe("answered");
    expect(pty.writes).toEqual([down, "2"]);
  });
});

type Opening = Awaited<ReturnType<typeof listedOnFakeTimers>>;
const cancellations: readonly {
  readonly name: string;
  readonly extraWrites: readonly string[];
  readonly revoke: (opening: Opening, controller: AbortController) => void | Promise<void>;
}[] = [
  { name: "an abort signal", extraWrites: [], revoke: (_, controller) => controller.abort() },
  {
    name: "raw caller input",
    extraWrites: [down],
    revoke: ({ session }) => session.sendKeys(down),
  },
  { name: "session closure", extraWrites: [], revoke: ({ session }) => session.stop() },
];

test.each(cancellations)("C-ATTN-13 $name cancels an answer after the first key", async ({
  revoke,
  extraWrites,
}) => {
  const opened = await listedOnFakeTimers();
  const { session, pty, answer, paintOffer } = opened;
  await closing(session, async () => {
    const controller = new AbortController();
    const pending = answer("Skip", { signal: controller.signal });
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(pty.writes).toEqual([down, "2"]);
    await revoke(opened, controller);
    expect(await pending).toEqual(answerFailed("aborted"));
    await paintOffer();
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs * 2);
    expect(pty.writes).toEqual([down, "2", ...extraWrites]);
  });
});

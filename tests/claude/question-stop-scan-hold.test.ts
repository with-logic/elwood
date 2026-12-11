/** A queued message stays held through a yielded Claude Stop scan (C-QUESTION-03). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
import { pasteSettleDelayMs } from "../../src/core/input/index.ts";
import { fixture } from "../unit/questions/helpers.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import {
  holdReasons,
  lastDecisionReason,
  runningWithGuidance,
} from "./guidance-session-helpers.ts";
import { ptys, resetFakes, tempDir } from "./helpers.ts";
import { delivery, heldMessage, idleFrame, recoverySession } from "./question-recovery-fixture.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await disposeQuestionSessions();
  resetFakes();
});

const escapeResult = readFileSync(
  new URL("../fixtures/claude-2.1.345/questions/escape-result.jsonl", import.meta.url),
  "utf8",
);

test("C-QUESTION-03 an owning Stop applies its queued guidance hold after scanning a dismissal", async () => {
  const watch = vi.spyOn(ClaudeTranscriptWatcher.prototype, "observe");
  const { session, submit, hook, stop } = await runningWithGuidance();
  let resumeScan = false;
  try {
    await submit("note");
    const path = join(tempDir(), "claude.jsonl");
    writeFileSync(path, "");
    await hook("PermissionRequest", {
      tool_name: "AskUserQuestion",
      tool_input: singleQuestionToolInput,
      tool_use_id: "question-1",
      prompt_id: "p1",
      transcript_path: path,
    });
    const pty = ptys[0];
    if (!pty) throw new Error("Missing Claude test PTY");
    const picker = fixture("freeform-questions");
    pty.emitData(
      `\x1b[2J\x1b[H${picker.lines.join("\r\n")}\x1b[${picker.cursorRow + 1};1H\x1b]0;✳ Claude Code\x07`,
    );
    await session.terminal.settled();
    expect(await session.listQuestions()).toHaveLength(1);
    const before = pty.writes.length;
    const queued = session.sendMessage(heldMessage);
    void queued.catch(() => undefined);
    const watcher = watch.mock.contexts[0];
    if (!(watcher instanceof ClaudeTranscriptWatcher)) throw new Error("Missing watcher");
    watcher.stop();
    const yielded = Promise.withResolvers<void>();
    const completed = Promise.withResolvers<void>();
    const scan = watcher.scan.bind(watcher);
    vi.spyOn(watcher, "scan").mockImplementation((onBacklog) =>
      scan((pass) => {
        onBacklog?.(() => {
          if (!resumeScan) return true;
          const more = pass();
          if (!more) completed.resolve();
          return more;
        });
        yielded.resolve();
      }),
    );
    // Each pass reads at most 4 MiB. The dismissal arrives in the first pass.
    const filler = `"${"x".repeat(256 * 1024 - 3)}"\n`.repeat(17);
    appendFileSync(path, escapeResult.replace("prompt-1", "p1") + filler);
    const ending = hook("Stop", {
      prompt_id: "p1",
      stop_hook_active: false,
      transcript_path: path,
    });
    await yielded.promise;
    pty.emitData(idleFrame);
    await session.terminal.settled();
    expect(await session.listQuestions()).toEqual([]);
    expect(session.status).toBe("running");
    expect(pty.writes.slice(before)).toEqual([]);
    resumeScan = true;
    await ending;
    await completed.promise;
    expect(lastDecisionReason(session)).toBe(holdReasons.queued);
    await stop("q1");
    await queued;
    expect(pty.writes.slice(before)).toEqual(delivery);
  } finally {
    resumeScan = true;
    await session.teardown();
  }
});

test("C-QUESTION-03 a Stop arriving after an ordinary paste holds its Enter", async () => {
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<undefined>();
  const h = await recoverySession({
    Stop: () => {
      entered.resolve();
      return decision.promise;
    },
  });
  const staged = Promise.withResolvers<void>();
  const write = h.pty.write.bind(h.pty);
  vi.spyOn(h.pty, "write").mockImplementation((bytes) => {
    write(bytes);
    if (bytes === delivery[0]) staged.resolve();
  });
  h.startClock();
  await h.paint();
  const queued = h.queue();
  await vi.advanceTimersByTimeAsync(0);
  await staged.promise;
  const fields = { prompt_id: "turn" };
  await h.hook("PermissionRequest", fields);
  const stop = h.hook("Stop", { ...fields, stop_hook_active: false });
  try {
    await entered.promise;
    await h.hook("PostToolUseFailure", { ...fields, error: "Interrupted", is_interrupt: true });
    await h.paint();
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 3);
    expect(h.pty.writes).toEqual([delivery[0]]);

    decision.resolve(undefined);
    await stop;
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 3);
    await queued;
    expect(h.pty.writes).toEqual(delivery);
  } finally {
    decision.resolve(undefined);
    await stop;
  }
});

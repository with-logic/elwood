/** Replay idle Codex composers below a completed multiline prompt (C-API-76). */
import { expect, test, vi } from "vitest";
import { resumeCodex } from "../../src/index.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { observeBackstopSession } from "../helpers/backstop-session.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, ptys } from "./helpers.ts";

const placeholder = "Ask Codex to do anything";

function replay(version: string, text: string) {
  const rows = text.trimEnd().split("\n");
  const cursorY = rows.indexOf(`› ${placeholder}`);
  const paintRows = (draft = placeholder) =>
    nativeFrameOutput({
      text: rows.with(cursorY, `› ${draft}`).join("\n"),
      title: "Check workstream status | project",
      cursorY,
      cursorX: draft === placeholder ? 2 : 2 + draft.length,
      visible: true,
    });
  return { version, paintRows, cols: rows[cursorY - 1]!.length };
}

const summary = capturedFrame("codex-0.177.4/composer/completed-multiline");
/** Captured screens, by the row after the prompt that shows it is history. */
const replays = {
  "▸ Worked for 14s • 3:00 AM": replay("0.177.4", summary),
  "▸ Worked for 14s • 15:45": replay("0.177.4", summary.replace("3:00 AM", "15:45")),
  "✔ You approved codex to run": replay(
    "0.180.0",
    capturedFrame("codex-0.180.0/approved-command-100"),
  ),
} as const;

test.each([
  ["start", "▸ Worked for 14s • 3:00 AM"],
  ["resume", "▸ Worked for 14s • 3:00 AM"],
  ["start", "▸ Worked for 14s • 15:45"],
  ["resume", "▸ Worked for 14s • 15:45"],
  ["start", "✔ You approved codex to run"],
  ["resume", "✔ You approved codex to run"],
] as const)("C-API-76 %s sends below completed multiline history with '%s'", async (launch, row) => {
  const { version, paintRows, cols } = replays[row];
  const options = { initialSize: { cols, rows: 40 }, inputTargetTimeout: "never" } as const;
  const first = await start(options, { version });
  const { cwd, session: original } = first;
  await becomeReady(original.elwoodSessionId, cwd);
  let session = original;
  try {
    let controls = { paint: first.paint, writes: first.writes };
    if (launch === "resume") {
      vi.useRealTimers();
      await original.stop();
      session = await resumeCodex({ ...options, cwd, elwoodSessionId: original.elwoodSessionId });
      controls = await observeBackstopSession(session, () => ptys[1]!);
    }
    const { paint, writes } = controls;
    const idle = paintRows();
    const message = "next ordinary message";
    const draft = paintRows(message);
    expect(idle).toContain(row);
    await paint(idle);
    const sent = session.sendMessage(message);
    void sent.catch(() => {});
    await vi.advanceTimersByTimeAsync(150);
    expect(writes()[0]).toBe(paste(message));
    await paint(draft);
    await vi.advanceTimersByTimeAsync(250);
    await sent;
    expect(writes()).toEqual([paste(message), "\r"]);

    // Completed history cannot clear the first message's still-visible draft.
    const next = session.sendMessage("follow-up");
    void next.catch(() => {});
    await paint(draft);
    await vi.advanceTimersByTimeAsync(250);
    expect(writes()).toEqual([paste(message), "\r"]);
    await paint(idle);
    await vi.advanceTimersByTimeAsync(250);
    expect(writes()).toEqual([paste(message), "\r", paste("follow-up"), "\r"]);
    await next;
  } finally {
    if (launch === "resume") {
      vi.useRealTimers();
      await session.teardown();
    }
  }
});

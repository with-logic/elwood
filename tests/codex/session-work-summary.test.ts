/** Replay the idle Codex 0.177.4 composer after a completed multiline prompt (C-API-76). */
import { expect, test, vi } from "vitest";
import { resumeCodex } from "../../src/index.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { observeBackstopSession } from "../helpers/backstop-session.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, ptys } from "./helpers.ts";

const rows = capturedFrame("codex-0.177.4/composer/completed-multiline").trimEnd().split("\n");
const placeholder = "Ask Codex to do anything";
const cursorY = rows.indexOf(`› ${placeholder}`);

function paintRows(time: string, draft = placeholder) {
  const text = rows.with(cursorY, `› ${draft}`).join("\n").replace("3:00 AM", time);
  return nativeFrameOutput({
    text,
    title: "Check workstream status | project",
    cursorY,
    cursorX: draft === placeholder ? 2 : 2 + draft.length,
    visible: true,
  });
}

const options = {
  initialSize: { cols: rows[cursorY - 1]!.length, rows: 40 },
  inputTargetTimeout: "never",
} as const;

test.each([
  ["start", "3:00 AM"],
  ["resume", "3:00 AM"],
  ["start", "15:45"],
  ["resume", "15:45"],
] as const)("C-API-76 %s sends below completed multiline history at %s", async (launch, time) => {
  const first = await start(options, { version: "0.177.4" });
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
    const idle = paintRows(time);
    expect(idle).toContain(`▸ Worked for 14s • ${time}`);
    await paint(idle);
    const sent = session.sendMessage("next ordinary message");
    void sent.catch(() => {});
    await vi.advanceTimersByTimeAsync(150);
    expect(writes()[0]).toBe(paste("next ordinary message"));
    await paint(paintRows(time, "next ordinary message"));
    await vi.advanceTimersByTimeAsync(250);
    await sent;
    expect(writes()).toEqual([paste("next ordinary message"), "\r"]);

    // Completed history cannot clear the first message's still-visible draft.
    const next = session.sendMessage("follow-up");
    void next.catch(() => {});
    await paint(paintRows(time, "next ordinary message"));
    await vi.advanceTimersByTimeAsync(250);
    expect(writes()).toEqual([paste("next ordinary message"), "\r"]);
    await paint(idle);
    await vi.advanceTimersByTimeAsync(250);
    expect(writes()).toEqual([paste("next ordinary message"), "\r", paste("follow-up"), "\r"]);
    await next;
  } finally {
    if (launch === "resume") {
      vi.useRealTimers();
      await session.teardown();
    }
  }
});

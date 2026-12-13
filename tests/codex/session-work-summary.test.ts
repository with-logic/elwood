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

function paintRows(draft = placeholder) {
  const text = rows.with(cursorY, `› ${draft}`).join("\n");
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
  "start",
  "resume",
] as const)("C-API-76 %s accepts one ordinary send below a completed multiline prompt", async (launch) => {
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
    await paint(paintRows());
    const sent = session.sendMessage("next ordinary message");
    void sent.catch(() => {});
    await vi.advanceTimersByTimeAsync(150);
    expect(writes()[0]).toBe(paste("next ordinary message"));
    await paint(paintRows("next ordinary message"));
    await vi.advanceTimersByTimeAsync(250);
    await sent;
    expect(writes()).toEqual([paste("next ordinary message"), "\r"]);
  } finally {
    if (launch === "resume") {
      vi.useRealTimers();
      await session.teardown();
    }
  }
});

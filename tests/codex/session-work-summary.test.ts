/** Replay the idle Codex 0.177.4 composer after a completed multiline prompt (C-API-76). */
import { expect, test, vi } from "vitest";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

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

test("a completed multiline prompt above the idle composer permits one ordinary send", async () => {
  const { session, cwd, paint, writes } = await start(
    {
      initialSize: { cols: rows[cursorY - 1]!.length, rows: 40 },
      inputTargetTimeout: "never",
    },
    { version: "0.177.4" },
  );
  await becomeReady(session.elwoodSessionId, cwd);
  await paint(paintRows());
  const sent = session.sendMessage("next ordinary message");
  void sent.catch(() => {});
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()[0]).toBe(paste("next ordinary message"));
  await paint(paintRows("next ordinary message"));
  await vi.advanceTimersByTimeAsync(250);
  await sent;
  expect(writes()).toEqual([paste("next ordinary message"), "\r"]);
});

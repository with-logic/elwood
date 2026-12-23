/** Replay the idle Codex 0.180.0 composer below a wrapped message and an approval (C-API-76). */
import { expect, test, vi } from "vitest";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

const rows = capturedFrame("codex-0.180.0/approved-command-100").trimEnd().split("\n");
const placeholder = "Ask Codex to do anything";
const cursorY = rows.indexOf(`› ${placeholder}`);

const composer = (draft?: string) =>
  nativeFrameOutput({
    text: rows.with(cursorY, `› ${draft ?? placeholder}`).join("\n"),
    title: "Approved command | project",
    cursorY,
    cursorX: 2 + (draft?.length ?? 0),
    visible: true,
  });

test("C-API-76 the next message is sent below a wrapped message whose command was approved", async () => {
  const { cwd, session, paint, writes } = await start(
    { initialSize: { cols: 100, rows: rows.length }, inputTargetTimeout: "never" },
    { version: "0.180.0" },
  );
  await becomeReady(session.elwoodSessionId, cwd);
  await paint(composer());
  const sent = session.sendMessage("next message");
  void sent.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()[0]).toBe(paste("next message"));
  await paint(composer("next message"));
  await vi.advanceTimersByTimeAsync(250);
  await sent;
  expect(writes()).toEqual([paste("next message"), "\r"]);
});

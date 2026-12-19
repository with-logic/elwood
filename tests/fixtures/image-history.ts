/** Native frames with a previous image-bearing prompt and an empty composer (C-API-44/80). */
import { capturedFrame } from "../helpers/captured-frames.ts";
import { stagedDraftFrame } from "./claude-drawn-cursor.ts";

export function codexImageHistory() {
  const idle = capturedFrame("codex-0.174.0/composer/after-turn-70").trimEnd();
  const history = idle.replace("› Reply", "› [Image #1] Reply");
  const cursorY = idle.split("\n").findLastIndex((row) => row.startsWith("› "));
  const previous = history.split("\n").findIndex((row) => row.startsWith("› [Image #1]"));
  const frame = { text: history, cursorX: 2, cursorY, visible: true, title: "project" };
  return { idle, history, previous, frame };
}

export function claudeImageHistory() {
  const empty = stagedDraftFrame("empty");
  const old = empty.text.replace("\n\n\n\n", "\n❯ [Image #1]\n\n⏺ prior answer\n");
  return { empty, old };
}

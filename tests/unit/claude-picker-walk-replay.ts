/**
 * Replays of key-by-key walks captured from the real Claude 2.1.310 picker, for the window
 * walk tests (PRD §5.3, C-API-23, C-API-24).
 */
import { capturedFrame, capturedWalk } from "../helpers/captured-frames.ts";

export const fromTop = capturedWalk("claude-2.1.310/model-picker/walk-down-from-top");
export const openedScrolled = capturedWalk("claude-2.1.310/model-picker/walk-opened-scrolled");

/** The 13 models of the captured account, in picker order. */
export const catalog = [
  "default",
  "claude-opus-5-5",
  "claude-fable-5-1",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "claude-haiku-4-5",
  "claude-sonnet-5",
  "claude-opus-5",
  "claude-fable-5",
  "claude-opus-4-8",
  "claude-opus-4-7",
  "claude-opus-4-6",
  "claude-sonnet-4-6",
];

export const topWindow = capturedFrame("claude-2.1.310/model-picker/top-window");

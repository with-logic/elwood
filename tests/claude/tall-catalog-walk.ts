/** The 100×30 Claude 2.1.345 catalog listing recorded before the short-pane comparisons (C-API-41). */
import { readFileSync } from "node:fs";
import type { CapturedWalk, WalkKey } from "../helpers/captured-frames.ts";

const file = new URL(
  "../fixtures/claude-2.1.345/model-picker/short-pane-walks.json",
  import.meta.url,
);
const capture: {
  frames: string[];
  walks: {
    rows: number;
    action: string;
    steps: ["/model" | "\u001b" | WalkKey, number | null][];
  }[];
} = JSON.parse(readFileSync(file, "utf8"));
const listing = capture.walks.find((walk) => walk.rows === 30 && walk.action === "list")!;
// /model and the closing Escape have no picker paint. Enter produces the opening frame.
const [opening, ...steps] = listing.steps.flatMap(([key, next]) => {
  if (next === null) return [];
  if (key === "/model" || key === "\u001b") throw new Error("Unexpected picker paint");
  return [{ key, frame: capture.frames[next]! }];
});
if (opening?.key !== "\r") throw new Error("Missing native picker opening frame");
export const tallCatalogWalk: CapturedWalk = { opening: opening.frame, steps };

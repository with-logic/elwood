/** The 100×30 Claude 2.1.345 catalog listing recorded before the short-pane comparisons (C-API-41). */
import type { CapturedWalk } from "../helpers/captured-frames.ts";

import { shortPaneWalks } from "./short-pane-walks.ts";

const listing = shortPaneWalks.find((walk) => walk.rows === 30 && walk.action === "list");
if (!listing) throw new Error("Missing native 100×30 Claude catalog listing");
// /model and the closing Escape have no picker paint. Enter produces the opening frame.
const [opening, ...steps] = listing.steps.flatMap(([key, frame]) => {
  if (frame === null) return [];
  if (key === "/model" || key === "\u001b" || key === "s")
    throw new Error("Unexpected picker paint");
  return [{ key, frame }];
});
if (opening?.key !== "\r") throw new Error("Missing native picker opening frame");
export const tallCatalogWalk: CapturedWalk = { opening: opening.frame, steps };

/** Binds a structured answer to the listed native Codex offer (PRD §5.13, C-ATTN-13). */
import type { NumberedOption } from "../../core/terminal-options.ts";
import type { UpdateSkipRequest } from "./types.ts";

export type CodexUpdateAnswerProof = {
  readonly choice: Pick<NumberedOption, "number" | "label">;
  readonly matchesOffer: (frame: string) => boolean;
  /** Confirms an intact, settled native frame while the answer's deadline is live. */
  readonly confirms: (frame: string) => boolean;
  /** New PTY bytes can arrive after the render barrier's earlier observation. */
  readonly waitingForOutput: () => boolean;
};

export type DrawnUpdateOffer = Pick<
  UpdateSkipRequest,
  "screenText" | "writeAutomation" | "readFrame"
> & {
  /** Same token across control-only rereads of this printable native paint. */
  readonly paint: { hostKeyClaimed: boolean };
};

/** Waits with the latest draw's writer if the same offer repaints before dispatch. */
export function guardedHostUpdateAnswer(
  readDraw: () => DrawnUpdateOffer | undefined,
  proof: CodexUpdateAnswerProof,
): UpdateSkipRequest["writeAutomation"] {
  return async (digit, ownsChoice) => {
    for (let draw = readDraw(); draw !== undefined; draw = readDraw()) {
      let observeAgain = false;
      const result = await draw.writeAutomation(digit, (frame) => {
        if (!ownsChoice(frame)) return false;
        if (!proof.confirms(frame)) {
          observeAgain = proof.waitingForOutput();
          return false;
        }
        if (!proof.matchesOffer(frame)) return false;
        observeAgain = readDraw() !== draw;
        if (observeAgain || draw.paint.hostKeyClaimed) return false;
        // Reserve at dispatch, even if the subsequent write cannot report fulfillment.
        draw.paint.hostKeyClaimed = true;
        return true;
      });
      if (!observeAgain) return result === "withheld" ? "withheld" : "written";
    }
    return "withheld";
  };
}

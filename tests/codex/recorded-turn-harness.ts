/** A Codex turn whose start is reported, for tests of what ends it (PRD §5.3, C-TURN-02). */
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { watchEnds } from "../helpers/watch-ends.ts";
import { recordedSuccessor } from "./rollout-successor-fixture.ts";
import { workingTurn } from "./shared-turn-harness.ts";

export { limitMs, watchEnds } from "../helpers/watch-ends.ts";
export const interrupted = codexTty(capturedFrame("codex-0.174.0/composer/interrupted-70"));
export const working = codexTty(capturedFrame("codex-0.174.0/composer/working-70"));

export async function recordedTurn(initial?: "submit_only") {
  const h = await workingTurn(initial);
  return { ...h, ...watchEnds(h.session), aborted: recordedSuccessor(h.turnId).end };
}

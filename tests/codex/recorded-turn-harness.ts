/** A Codex turn whose start is reported, for tests of what ends it (PRD §5.3, C-TURN-02). */
import { vi } from "vitest";
import { onNativeBoundary } from "../../src/core/simple/native-boundary.ts";
import type { CodexSessionApi } from "../../src/index.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { recordedSuccessor } from "./rollout-successor-fixture.ts";
import { workingTurn } from "./shared-turn-harness.ts";

/** C-TURN-02's limit, written out so a changed constant fails. */
export const limitMs = 5_000;
export const interrupted = codexTty(capturedFrame("codex-0.174.0/composer/interrupted-70"));
export const working = codexTty(capturedFrame("codex-0.174.0/composer/working-70"));

/** What ended a session's turns, and what an interrupted `send()` would have settled from. */
export function watchEnds(session: CodexSessionApi) {
  const warnings: string[] = [];
  session.on("warning", ({ code }) => warnings.push(code));
  const boundaries: string[] = [];
  onNativeBoundary(session, ({ kind }) => {
    if (session.status === "ready") boundaries.push(kind);
  });
  const lastEnd = () => session.statusDecisions().findLast(({ to }) => to === "ready")?.evidence;
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  return { warnings, boundaries, lastEnd, wait };
}

export async function recordedTurn(initial?: "submit_only") {
  const h = await workingTurn(initial);
  return { ...h, ...watchEnds(h.session), aborted: recordedSuccessor(h.turnId).end };
}

/** What ended a session's turns, for tests of its native end record (PRD §5.3, C-TURN-02). */
import { vi } from "vitest";
import type { ElwoodAgentSession } from "../../src/core/agent-session.ts";
import { onNativeBoundary } from "../../src/core/simple/native-boundary.ts";

/** C-TURN-02's limit, written out so a changed constant fails. */
export const limitMs = 5_000;

/** What ended a session's turns, and what an interrupted `send()` would have settled from. */
export function watchEnds(session: ElwoodAgentSession) {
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

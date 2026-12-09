/**
 * A render wait before the session's terminal is bound: nothing is rendering, no launch has
 * handed off, and no input is staged (PRD §5.3, C-PTY-10, C-API-76).
 */
import { expect, test } from "vitest";
import { createRenderWait } from "../../src/runtime/session/render-wait.ts";

test("C-API-76 an unbound render wait reports no render, no handoff and no staged input", () => {
  const render = createRenderWait(() => {});
  expect(render.awaitingFrame()).toBe(false);
  expect(render.rendering()).toBe(false);
  expect(render.releaseGate.paintedAfterHandoff()).toBe(false);
  expect(render.releaseGate.withoutStagedEcho("› Update now")).toBe("› Update now");
  // Nothing is bound to stop.
  render.releaseGate.stopPaintTracking();
});

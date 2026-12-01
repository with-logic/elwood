/**
 * Shared fixtures for the ClaudeSessionApi.login conformance suites (C-API-43).
 * Provides readiness bootstrap plus a helper that drives a FRESH `ready`
 * transition — the signal `login()` now waits for after "Login successful."
 * before it resolves (a success banner alone no longer proves usability).
 */

import type { ClaudeHookEventFor, ClaudeSessionApi } from "../../src/index.ts";
import { asScreen } from "../helpers/model-pickers.ts";
import { ptys } from "./helpers.ts";

export const ESC = String.fromCharCode(27);
export const ARROW_DOWN = `${ESC}[B`;
/** Renders the working-turn token so turn-state detects a started turn. */
export const WORKING_FOOTER = "❯ \r\n  ⏵⏵ bypass permissions · esc to interrupt · ← for agents";

export const instructionsLoaded = (cwd: string) =>
  ({
    hook_event_name: "InstructionsLoaded",
    session_id: "claude-1",
    cwd,
    file_path: "/tmp/CLAUDE.md",
    memory_type: "Project",
    load_reason: "session_start",
  }) satisfies ClaudeHookEventFor<"InstructionsLoaded">;

export const stopHook = (cwd: string) => ({
  hook_event_name: "Stop",
  session_id: "claude-1",
  cwd,
  stop_hook_active: false,
});

/** Reach initial readiness via the InstructionsLoaded hook. */
export async function ready(cwd: string, session: ClaudeSessionApi): Promise<void> {
  await ptys[0]!.dispatchHook(session.elwoodSessionId, instructionsLoaded(cwd));
}

/**
 * Emit the fresh running→ready transition `login()`'s `awaitUsable` waits for: a
 * working footer reaches `running`, then a Stop hook ends the turn to `ready`.
 * The footer is re-emitted each tick until `running` is observed — the fake
 * terminal coalesces same-tick frames, so a single emit can be dropped when it
 * races an adjacent frame (e.g. the success banner emitted just before). Does NOT
 * wait for the final `ready` itself (a queued follow-up op can immediately flip
 * the session back to `running`); callers synchronize on the `login()` promise.
 */
export async function driveFreshReady(cwd: string, session: ClaudeSessionApi): Promise<void> {
  while (session.status !== "running") {
    ptys[0]!.emitData(WORKING_FOOTER);
    await new Promise((r) => setTimeout(r, 20));
  }
  await ptys[0]!.dispatchHook(session.elwoodSessionId, stopHook(cwd));
}

/**
 * Complete a login: render "Login successful.", let the driver's poll CONSUME it
 * (so `awaitUsable` has begun waiting for the NEXT ready), THEN drive a fresh
 * running→ready transition. Ordering matters — `awaitUsable` waits for a ready
 * STRICTLY AFTER success is detected, so the fresh ready must land after the
 * driver observed success, not before. The settle delay covers the driver's
 * ~100 ms outcome-poll interval.
 */
export async function succeedAndRecover(cwd: string, session: ClaudeSessionApi): Promise<void> {
  ptys[0]!.emitData(asScreen("Login successful."));
  await new Promise((r) => setTimeout(r, 250));
  await driveFreshReady(cwd, session);
}

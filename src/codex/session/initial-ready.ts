/** Contains Codex initial-ready Promise observers without hiding synchronous fallback (C-API-42). */
import {
  type HookObservation,
  initialReadyObservationBoundary,
} from "../../core/hook-observation.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import type { SessionStatusEngine } from "../../runtime/status-evidence.ts";
import type { CodexTranscriptWatcher } from "../transcript/watcher.ts";
import type { CodexEventMap } from "./types.ts";

export function observeCodexInitialReady(
  emitter: TypedEmitter<CodexEventMap>,
  elwoodSessionId: string,
  advance: () => void,
  hookObservation?: HookObservation,
): void {
  const observation = hookObservation ?? initialReadyObservationBoundary(emitter, elwoodSessionId);
  observation.runRejections("lifecycle", advance);
  if (!hookObservation) observation.report();
}

/** The first hook cannot establish an idle session if its earlier committed records were lost. */
export function holdUnverifiedStartup(
  watcher: CodexTranscriptWatcher | undefined,
  engine: SessionStatusEngine,
): boolean {
  if (!watcher?.startupPrefixUnverified) return false;
  engine.submit("initial_ready", { holdReason: "the fresh Codex rollout prefix is unverified" });
  return true;
}

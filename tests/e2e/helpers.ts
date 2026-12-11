/**
 * Shared helpers for real adapter e2e tests: typed session observation, polling,
 * prompt readiness, and cleanup.
 * Implements PRD §12 and C-E2E-01 through C-E2E-04. Availability/skip logic lives in
 * `availability.ts`; scratch dirs and the Codex sandbox in `scratch.ts`; direct bridge
 * invocation in `bridge-helpers.ts`; polling in `wait-for.ts`. All are re-exported here.
 */

import { existsSync } from "node:fs";
import type {
  CodexSessionApi,
  CodexTranscriptEvent,
  ElwoodActivityEvent,
  ElwoodCommonEventMap,
  ElwoodWarningEvent,
  HookErrorEvent,
} from "../../src/index.ts";
import type { AgentName } from "./availability.ts";
import { isNestedClaudeVariable } from "./claude-temp.ts";
import { type E2eSession, eventSource, type HookEvent } from "./session-events.ts";
import { waitFor } from "./wait-for.ts";

export {
  type AgentName,
  requireAll,
  skipIf,
  skipNow,
  skipReason,
  skipTurns,
  turnsEnabled,
} from "./availability.ts";
export { invokeHookBridge, parseJsonOutput } from "./bridge-helpers.ts";
export {
  type CodexSandbox,
  codexAuthMissing,
  type E2eProject,
  makeProject,
  sandboxedCodexHome,
  seedCodexHome,
} from "./scratch.ts";
export { e2eTimeoutMs } from "./timeout.ts";
export { waitFor } from "./wait-for.ts";

/** A model Codex does not serve: it refuses a turn on it before any quota is used. */
export const bogusCodexModel = "gpt-elwood-nonexistent-model";
/** A model name real Claude refuses before any model quota is consumed. */
export const bogusClaudeModel = "elwood-bogus-model";

export type { E2eSession, HookEvent } from "./session-events.ts";

// The suite emulates an agent launched from the user's own terminal. When the
// suite itself runs nested inside a Claude Code session, claude >= 2.1.201
// skips conversation persistence for the nested instance (no projects/*.jsonl
// is written), which silently breaks every resume flow. Strip the nesting
// markers so spawned agents behave exactly as they would for a real user. Claude's temp
// root stays: `claude-home.ts` set it to a private directory.
for (const key of Object.keys(process.env))
  if (isNestedClaudeVariable(key)) delete process.env[key];

export type ObservedSession = {
  readonly terminal: string[];
  readonly statuses: ElwoodCommonEventMap["status"][];
  readonly activities: ElwoodActivityEvent[];
  readonly hooks: HookEvent[];
  readonly warnings: ElwoodWarningEvent[];
  readonly hookErrors: HookErrorEvent[];
  dispose(): void;
};

/** What a Codex session emitted, its `codex:transcript` events included. */
export type ObservedCodexSession = ObservedSession & {
  readonly transcripts: CodexTranscriptEvent[];
};

export function observeSession(session: E2eSession): ObservedSession {
  const source = eventSource(session);
  const observed = {
    terminal: [] as string[],
    statuses: [] as ElwoodCommonEventMap["status"][],
    activities: [] as ElwoodActivityEvent[],
    hooks: [] as HookEvent[],
    warnings: [] as ElwoodWarningEvent[],
    hookErrors: [] as HookErrorEvent[],
  };
  const unsubscribers = [
    source.on("terminal:data", (event) => observed.terminal.push(event.data)),
    source.on("status", (event) => observed.statuses.push(event)),
    source.on("activity", (event) => observed.activities.push(event)),
    source.on("hook", (event) => observed.hooks.push(event)),
    source.on("warning", (event) => observed.warnings.push(event)),
    source.on("hookError", (event) => observed.hookErrors.push(event)),
  ];
  return {
    ...observed,
    dispose: () => {
      for (const unsubscribe of unsubscribers) unsubscribe();
    },
  };
}

/** Observes a Codex session like `observeSession`, also collecting its `codex:transcript`. */
export function observeCodexSession(session: CodexSessionApi): ObservedCodexSession {
  const observed = observeSession(session);
  const transcripts: CodexTranscriptEvent[] = [];
  const unsubscribe = session.on("codex:transcript", (event) => transcripts.push(event));
  return {
    ...observed,
    transcripts,
    dispose: () => {
      observed.dispose();
      unsubscribe();
    },
  };
}

export async function prepareInteractivePrompt(
  session: E2eSession,
  observed: ObservedSession,
  agent: AgentName,
): Promise<void> {
  await waitFor(
    () => (observed.terminal.join("").length > 0 ? true : undefined),
    `${agent} PTY data`,
    45_000,
  );
  await waitFor(() => {
    const text = session.terminal.snapshot().text;
    return promptReady(text, agent) ? true : undefined;
  }, `${agent} interactive prompt`);
}

export function hookNamed(events: readonly HookEvent[], name: string): HookEvent | undefined {
  return events.find((event) => event.hook_event_name === name);
}

export function hasActivity(events: readonly ElwoodActivityEvent[]): boolean {
  return events.length > 0;
}

/**
 * Tears the session down, falling back to kill. Resolves whether either confirmed the
 * session stopped: when neither did, its CLI may still run and use its private home.
 */
export async function cleanup(session: E2eSession | undefined): Promise<boolean> {
  if (!session) return true;
  try {
    await session.teardown();
    return true;
  } catch {
    try {
      await session.kill();
      return true;
    } catch {
      // Best effort cleanup after a failed real-agent test.
      return false;
    }
  }
}

export function pathRemoved(path: string): boolean {
  return !existsSync(path);
}

function promptReady(text: string, agent: AgentName): boolean {
  if (/Press enter to continue/i.test(text)) return false;
  if (agent === "claude")
    return /bypass permissions|tokens|Claude Code/i.test(text) && /❯|>/.test(text);
  return /gpt-|tokens|codex/i.test(text) && /›|>/.test(text);
}

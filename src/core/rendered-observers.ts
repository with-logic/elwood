/**
 * Applies turn-state and attention watchers to a rendered frame and submits
 * the resulting evidence. Attention activity marks new blocks and changed blocking
 * rules; identical-rule repaints stay quiet.
 * Implements PRD §5.3 turn and blocked detection.
 */

import type { ElwoodActivityEvent, ElwoodAgentKind } from "./activity/index.ts";
import {
  type AttentionActivitySource,
  type AttentionWatcher,
  activityFromAttention,
} from "./attention.ts";
import { runEach } from "./contained.ts";
import {
  type FrameFactReader,
  type RenderedFrame,
  readScreenFacts,
  type ScreenFactReading,
  type ScreenFactTable,
} from "./screen-facts.ts";
import { confirmNativeBoundary } from "./simple/native-boundary.ts";
import type { TrustPromptIdFor } from "./trust/prompts.ts";
import type { TurnStateWatcher } from "./turn-state.ts";
import type { ElwoodSessionStatus, ElwoodStatusDecision, ElwoodStatusEvidence } from "./types.ts";

export type RenderedObserverTarget = {
  submitEvidence(
    kind: ElwoodStatusEvidence,
    workingVisible?: boolean,
  ): Pick<ElwoodStatusDecision, "to">;
  /** The session's current lifecycle status — lets the turn watcher release resume
   * settling when a turn is already running from EVIDENCE (see
   * TurnStateWatcher.observe). Typed as the bounded status union so an invalid test
   * double or typo can't silently disable the `status === "running"` path. */
  readonly status: ElwoodSessionStatus;
};

export type RenderedObservers<A extends ElwoodAgentKind = ElwoodAgentKind> = {
  readonly turn: TurnStateWatcher;
  readonly attention: AttentionWatcher;
  /** The superset fact table (includes blocking/attention rules). */
  readonly table: ScreenFactTable;
  readonly readFacts?: FrameFactReader;
  readonly agent: A;
  readonly elwoodSessionId: string;
  readonly emitActivity: (event: ElwoodActivityEvent) => void;
};

export function observeRenderedFrame(
  observers: RenderedObservers,
  frame: RenderedFrame,
  session: RenderedObserverTarget | undefined,
): ScreenFactReading {
  const reading = readRenderedFrame(observers, frame);
  observeRenderedReading(observers, reading, session);
  return reading;
}

/**
 * Include a retained trust hold as an ordinary blocking fact (C-TRUST-01). The automation
 * hold is any startup automation's: a trust answer, or Codex's update-skip repaint (C-CODEX-27).
 */
export function readRenderedFrame<A extends ElwoodAgentKind>(
  observers: RenderedObservers<A>,
  frame: RenderedFrame,
  trustBlock?: TrustPromptIdFor<A>,
  automationInputBlocking = false,
): ScreenFactReading & { readonly retainedTrust?: true } {
  // Classify the frame once; turn and attention watchers share the reading, and the
  // reading is returned so the caller can drive resume-readiness off the same facts.
  // Pending automation owns partial trust repaints, but current human gates still win.
  const suppressedRule =
    automationInputBlocking || trustBlock !== undefined
      ? observers.table.automationOwnedFallback
      : undefined;
  const reading =
    observers.readFacts?.(frame, suppressedRule) ??
    readScreenFacts(observers.table, frame, suppressedRule);
  if (trustBlock === undefined || reading.facts.blocking_prompt_visible) return reading;
  // This synthetic rule still holds input, but cannot identify what the CLI drew.
  return {
    ...withBlockingRules(reading, [`${observers.agent}-${trustBlock}-prompt`]),
    retainedTrust: true,
  };
}

/** A reading made blocking under the given attention rules. */
export function withBlockingRules(
  reading: ScreenFactReading,
  ruleIds: readonly string[],
): ScreenFactReading {
  return {
    facts: { ...reading.facts, blocking_prompt_visible: true },
    matched: [
      ...reading.matched,
      ...ruleIds.map((id) => ({
        id,
        fact: "blocking_prompt_visible" as const,
        region: "screen" as const,
      })),
    ],
  };
}

/**
 * Apply one classified reading after the caller has latched its input guards. A listener
 * that throws during one step does not skip the next; the first failure is rethrown after
 * them all, since the watchers have already spent this frame's edges (C-API-72).
 */
export function observeRenderedReading(
  observers: RenderedObservers,
  reading: ScreenFactReading,
  session: RenderedObserverTarget | undefined,
): void {
  const turnEdge = observers.turn.observe(reading.facts, session?.status === "running");
  runEach(
    () => {
      if (turnEdge === "started") session?.submitEvidence("rendered_turn_started");
    },
    () => {
      if (turnEdge !== "ended" || session === undefined) return;
      runEach(
        () => session.submitEvidence("rendered_turn_ended"),
        () => confirmNativeBoundary(session, { kind: "rendered" }),
      );
    },
    () => observeAttention(observers, reading, session),
  );
}

/** Publish one attention edge and apply the matching blocking or clearance evidence. */
export function observeAttention(
  observers: RenderedObservers,
  reading: ScreenFactReading,
  session: RenderedObserverTarget | undefined,
  source: AttentionActivitySource = "terminal",
): void {
  const attention = observers.attention.observe(reading);
  if (attention?.edge === "raised" || attention?.edge === "updated") {
    const { edge, ruleIds } = attention;
    let decision: Pick<ElwoodStatusDecision, "to"> | undefined;
    runEach(
      () => {
        if (edge === "raised" || session?.status !== "blocked")
          decision = session?.submitEvidence("blocking_prompt_shown");
      },
      () => {
        if (session === undefined || decision?.to === "blocked" || session.status === "blocked") {
          const { agent, elwoodSessionId } = observers;
          observers.emitActivity(activityFromAttention(agent, elwoodSessionId, ruleIds, source));
        }
      },
    );
  }
  if (attention?.edge === "cleared") {
    // Establish this real turn before public status listeners can observe running.
    // Resume replay settling must not swallow its next idle end edge.
    if (reading.facts.working_visible && session?.status === "blocked")
      observers.turn.adoptWorkingClearance(reading.facts, source === "terminal");
    session?.submitEvidence("blocking_prompt_cleared", reading.facts.working_visible);
  }
}

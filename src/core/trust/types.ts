/** Attempt descriptors distinguish trust input from confirmed clearance (PRD §5.4). */
import type { ElwoodAgentKind } from "../activity/index.ts";
import type { StartupWriteCompletion } from "../startup/write.ts";
import { optionInput, type SelectableOption } from "../terminal-options.ts";
import type { TrustPromptIdFor, TrustPromptSpec } from "./prompts.ts";
import { freshPhase, type NumberedRetry, type TrustPhase } from "./step.ts";
import { choiceIdentity, type TrustCandidate, type TrustView } from "./view.ts";
import type { TrustAttempt } from "./write.ts";

export type TrustPromptAutomation<A extends ElwoodAgentKind = ElwoodAgentKind> = {
  readonly prompt: TrustPromptIdFor<A>;
  readonly input: string;
};
/** Only "answer" admits a key. An unrecognized native menu waits and names the failed check at expiry. */
export type TrustAdmission = "answer" | "wait" | "unrecognized_menu" | "human";
export type UnverifiedTrustCheck = "trust_prompt_wording" | "trust_affirmative_option";
export type ReportUnverifiedTrust = (spec: TrustPromptSpec, check: UnverifiedTrustCheck) => void;
/** What an adapter supplies beside its clearance grammar (C-TRUST-01). */
export type TrustHooks = {
  readonly onUnverified?: ReportUnverifiedTrust | undefined;
  /** Told when blocking state changes without a frame (expiry, settlement). */
  readonly onStateChange?: (() => void) | undefined;
  /** What a numbered retry writes; the default retypes only after a rendered frame. */
  readonly numberedRetry?: NumberedRetry;
  /** Observe each rendered view and tell the responder when the caller owns the
   * current gate. Checked before automatic input can be scheduled. */
  readonly claimCallerOwnership?: ((view: TrustView) => boolean) | undefined;
  /**
   * Before every automatic key, retries included, the adapter's own check of a candidate: under
   * `autotrust`, or for an `answerPolicy: "always"` gate such as Codex hook trust. A gate it does
   * not judge returns `"answer"`; anything else writes no key (C-TRUST-02).
   */
  readonly admitAutomatic?: ((view: TrustCandidate) => TrustAdmission) | undefined;
  readonly guardWrite?:
    | ((view: TrustCandidate, write: TrustWriter) => ScopedTrustWriter | undefined)
    | undefined;
};
/** Raw PTY result; the coordinator separately owns cancellation and clearance. */
export type TrustWriteResult = void | Promise<void>;
export type TrustWriter = (input: string) => TrustWriteResult;
export type ScopedTrustWriter = (
  input: string,
  signal: AbortSignal,
  revoke: () => void,
) => TrustWriteResult;
export type TrustPromptResult<A extends ElwoodAgentKind = ElwoodAgentKind> =
  | {
      readonly kind: "attempted";
      readonly automation: TrustPromptAutomation<A>;
      readonly settled: Promise<StartupWriteCompletion>;
    }
  | { readonly kind: "option_pending"; readonly prompt: TrustPromptIdFor<A> }
  | undefined;

/** Mutable coordinator state stays owned by a single observed trust generation. */
export type Episode = {
  readonly candidate: TrustCandidate;
  unverifiedCheck: UnverifiedTrustCheck | undefined;
  blocked: boolean;
  expired: boolean;
  expiredIdentity: string | undefined;
  lastIdentity: string | undefined;
  attemptedIdentity: string | undefined;
  reportedPending: boolean;
  reportedUnverified: boolean;
  legacyAnswered: boolean;
  /** Raw caller input reached this gate; automation writes nothing more to it. */
  callerOwned: boolean;
  /** Every attempt at this gate shares it, so its writes and frames outlive each attempt. */
  readonly phase: TrustPhase;
  attempt: TrustAttempt | undefined;
};

/** A fresh episode for a newly observed candidate; only `blocked` carries over. */
export function newEpisode(
  candidate: TrustCandidate,
  blocked: boolean,
  unverifiedCheck: UnverifiedTrustCheck | undefined,
): Episode {
  return {
    candidate,
    blocked,
    unverifiedCheck,
    expired: false,
    expiredIdentity: undefined,
    lastIdentity: choiceIdentity(candidate),
    attemptedIdentity: undefined,
    reportedPending: false,
    reportedUnverified: false,
    legacyAnswered: false,
    callerOwned: false,
    phase: freshPhase(),
    attempt: undefined,
  };
}

export type TrustFrameEvidence = { readonly drawn?: boolean; readonly resizeGeneration?: number };

/**
 * After a resize, `drawn` attests to fresh printable PTY output for that resize generation.
 * A synthetic reread or control-only batch without that evidence (`drawn: false`) can
 * wake a waiting answer or retry (C-TRUST-01).
 */
export function noteFrame(
  episode: Episode,
  { drawn = true, resizeGeneration = 0 }: TrustFrameEvidence,
): void {
  const phase = episode.phase;
  if (drawn) phase.writeEvidence = "drawn";
  else if (
    phase.writeEvidence === "awaiting_draw" ||
    (phase.writeEvidence === "drawn" && phase.resizeGeneration !== resizeGeneration)
  )
    phase.writeEvidence = "reread";
  phase.resizeGeneration = resizeGeneration;
  episode.attempt?.wake();
}

/** The result announcing an attempt at `prompt`'s affirmative `option`. */
export function attempted<A extends ElwoodAgentKind>(
  prompt: TrustPromptIdFor<A>,
  option: SelectableOption,
  settled: Promise<StartupWriteCompletion>,
): TrustPromptResult<A> {
  return { kind: "attempted", automation: { prompt, input: optionInput(option) }, settled };
}

/**
 * The gate left the frame. An unconfirmed attempt lost its choice; a confirmed answer
 * keeps waiting for verified clearance or the gate's return, unless an off-allowlist
 * gate a human must answer replaced it (C-TRUST-01).
 */
export function leaveFrame(episode: Episode, offAllowlistGate: boolean): void {
  episode.lastIdentity = undefined;
  const confirmed = episode.phase.confirmationWriteFulfilled;
  if (episode.attempt !== undefined && confirmed && !offAllowlistGate) return;
  episode.attempt?.cancel();
  episode.attempt = undefined;
  episode.attemptedIdentity = undefined;
  // Another complete dialog replaced the gate, so the CLI drew its return afresh.
  if (offAllowlistGate) Object.assign(episode.phase, freshPhase());
}

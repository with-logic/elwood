/**
 * The rules one trust generation's frames apply to its episode: when an expired gate re-arms,
 * when a changed choice drops the attempt at the earlier one, and when automation writes
 * nothing to the gate (PRD §5.4, C-TRUST-01).
 */

import { runContained } from "../contained.ts";
import type { Episode, TrustAdmission, TrustHooks, UnverifiedTrustCheck } from "./types.ts";
import type { TrustCandidate } from "./view.ts";

/**
 * An expired gate shows a choice it did not expire on, or returns: automation re-arms.
 * `identity` is this frame's choice, `priorIdentity` the previous frame's.
 */
export function rearmsAfterExpiry({
  episode,
  identity,
  priorIdentity,
}: {
  readonly episode: Episode;
  readonly identity: string | undefined;
  readonly priorIdentity: string | undefined;
}): boolean {
  if (!episode.expired || identity === undefined) return false;
  return identity !== episode.expiredIdentity || priorIdentity === undefined;
}

/** A changed choice cancels the attempt at the earlier one. */
export function dropStaleAttempt(episode: Episode, identity: string | undefined): void {
  if (episode.attempt === undefined || episode.attempt.identity === identity) return;
  episode.attempt.cancel();
  episode.attempt = undefined;
  episode.attemptedIdentity = undefined;
}

/** An attempt is in flight, a legacy answer landed, or automation already answered this choice. */
function alreadyHandled(episode: Episode, identity: string): boolean {
  return (
    episode.attempt !== undefined ||
    episode.legacyAnswered ||
    episode.attemptedIdentity === identity
  );
}

/** Automation writes nothing here: the gate expired, caller input owns it, or it is handled. */
export function automationWritesNothing(episode: Episode, identity: string): boolean {
  return episode.expired || episode.callerOwned || alreadyHandled(episode, identity);
}

/** The failed recognition check from the last observed candidate. Admission can also be
 * waiting for launch-folder evidence even when the native menu was parsed successfully. */
export function failedTrustCheck(
  candidate: TrustCandidate,
  admission: TrustAdmission,
): UnverifiedTrustCheck | undefined {
  if (candidate.valid && !candidate.option) return "trust_affirmative_option";
  return !candidate.valid || admission === "unrecognized_menu" ? "trust_prompt_wording" : undefined;
}

/** Hand the gate to a person at its on-screen deadline (C-TRUST-01, C-ATTN-15). */
export function expireTrustEpisode(
  episode: Episode,
  hooks: TrustHooks,
  isCurrentAutotrust: () => boolean,
): void {
  episode.expired = true;
  episode.expiredIdentity = episode.lastIdentity;
  episode.blocked = true;
  episode.attempt?.cancel();
  episode.attempt = undefined;
  runContained(() => hooks.onStateChange?.());
  // A status listener can answer or close the gate as soon as it sees the human hold.
  const check = episode.unverifiedCheck;
  if (check && isCurrentAutotrust() && !episode.callerOwned && !episode.reportedUnverified) {
    episode.reportedUnverified = true;
    runContained(() => hooks.onUnverified?.(episode.candidate.spec, check));
  }
}

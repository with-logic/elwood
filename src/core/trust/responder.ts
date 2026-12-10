/** Owns trust episodes, on-screen budgets, and recoverable blocking (PRD §5.4/C-TRUST-01). */
import type { ElwoodAgentKind } from "../activity/index.ts";
import { runContained } from "../contained.ts";
import { AnsweredPrompt } from "./answered.ts";
import type { TrustClearance } from "./clearance.ts";
import { clearanceUnlessHidden } from "./clearance-seam.ts";
import { GateDeadline, gateBudgetMs } from "./deadline.ts";
import { automationWritesNothing, dropStaleAttempt, rearmsAfterExpiry } from "./episode-rules.ts";
import type { TrustPromptId, TrustPromptIdFor } from "./prompts.ts";
import type {
  Episode,
  TrustAdmission,
  TrustFrameEvidence,
  TrustHooks,
  TrustPromptResult,
  TrustWriteResult,
} from "./types.ts";
import { attempted, leaveFrame, newEpisode, noteFrame } from "./types.ts";
import { choiceIdentity, readTrustView, type TrustView, trustView } from "./view.ts";
import { TrustAttempt } from "./write.ts";

export type { TrustPromptAutomation, TrustPromptResult, TrustWriteResult } from "./types.ts";
export { trustPromptVisible } from "./view.ts";
export class TrustPromptResponder<A extends ElwoodAgentKind> {
  private episode: Episode | undefined;
  private humanPrompt: TrustPromptId | undefined;
  private readonly deadline = new GateDeadline();
  private readonly attempts = new Set<TrustAttempt>();
  private readonly answered = new AnsweredPrompt();
  private disposed = false;
  private readonly agent: A;
  private readonly autotrust: boolean;
  private readonly hooks: TrustHooks;
  private readonly clearance: TrustClearance;
  constructor(agent: A, clearance: TrustClearance, autotrust = false, hooks: TrustHooks = {}) {
    this.agent = agent;
    this.clearance = clearanceUnlessHidden(clearance);
    this.autotrust = autotrust;
    this.hooks = hooks;
  }
  get inputBlocking(): boolean {
    return this.humanPrompt !== undefined || this.episode !== undefined;
  }
  /** From the backstop, no hold: its prompt was answered and not drawn since (C-API-76). */
  get answeredPromptGone(): boolean {
    return this.inputBlocking && this.answered.gone(this.episode);
  }
  get blockedPrompt(): TrustPromptIdFor<A> | undefined {
    const id = this.episode?.blocked ? this.episode.candidate.spec.id : undefined;
    return (this.humanPrompt ?? id) as TrustPromptIdFor<A> | undefined;
  }
  /** A rearmed automatic attempt can retain the public blocked status. */
  get humanOwnedPrompt(): TrustPromptIdFor<A> | undefined {
    const episode = this.episode;
    const needsHuman = episode?.callerOwned || episode?.expired;
    const id = needsHuman ? episode.candidate.spec.id : this.humanPrompt;
    return id as TrustPromptIdFor<A> | undefined;
  }
  /** `readFrame` returns current settled text, or undefined while live evidence is unavailable. */
  handle(
    frame: string,
    write: (input: string) => TrustWriteResult,
    readFrame?: () => string | undefined,
    evidence: TrustFrameEvidence = {},
  ): TrustPromptResult<A> {
    if (this.disposed) return undefined;
    const priorIdentity = this.episode?.lastIdentity;
    const view = trustView(frame, this.agent, this.clearance);
    const admission = this.observe(view);
    if (this.hooks.claimCallerOwnership?.(view)) this.callerInput();
    if (this.episode !== undefined) noteFrame(this.episode, evidence);
    const episode = this.episode;
    if (view.kind !== "candidate" || episode === undefined || view.key !== episode.candidate.key)
      return undefined;
    const identity = choiceIdentity(view);
    episode.lastIdentity = identity;
    if (rearmsAfterExpiry({ episode, identity, priorIdentity })) {
      episode.attemptedIdentity = undefined;
      this.arm(episode);
    }
    if (readFrame === undefined && episode.attempt) return undefined;
    dropStaleAttempt(episode, identity);
    if (identity === undefined) {
      if (!view.valid || episode.reportedPending) return undefined;
      episode.reportedPending = true;
      return { kind: "option_pending", prompt: view.spec.id as TrustPromptIdFor<A> };
    }
    if (automationWritesNothing(episode, identity) || admission !== "answer") return undefined;
    const { admitAutomatic } = this.hooks;
    const read =
      readFrame && (() => readTrustView(readFrame, this.agent, this.clearance, admitAutomatic));
    const attempt = new TrustAttempt(view, identity, episode.phase, this.hooks.numberedRetry);
    episode.attempt = attempt;
    episode.attemptedIdentity = identity;
    this.attempts.add(attempt);
    const settled = attempt.start(write, read, this.deadline).then(
      (completion) => {
        this.attempts.delete(attempt);
        if (this.disposed || attempt.invalidated) return "cancelled" as const;
        if (this.episode !== episode || episode.attempt !== attempt) return completion;
        episode.attempt = undefined;
        if (attempt.lostChoice) episode.attemptedIdentity = undefined;
        if (read === undefined && completion === "answered") {
          episode.legacyAnswered = true;
          this.deadline.cancel();
        }
        if (read === undefined) return completion;
        const latest = read();
        if (latest === undefined) {
          episode.attemptedIdentity = undefined;
          return "cancelled" as const;
        }
        if (attempt.cleared) this.release(true);
        this.observe(latest);
        runContained(() => this.hooks.onStateChange?.());
        if (attempt.cleared && latest.kind === "candidate" && latest.spec.id === view.spec.id)
          return "cancelled" as const;
        return completion;
      },
      (error: unknown) => {
        this.attempts.delete(attempt);
        if (this.episode !== episode || episode.attempt !== attempt) return "cancelled" as const;
        episode.attempt = undefined;
        episode.attemptedIdentity = undefined;
        throw error;
      },
    );
    return attempted(view.spec.id as TrustPromptIdFor<A>, view.option!, settled);
  }
  /** Raw caller input revokes automation for this gate before its keys are written. */
  callerInput(): void {
    this.hostAnswer();
    if (this.episode === undefined) return;
    this.episode.callerOwned = true;
    this.episode.attempt?.cancel();
  }
  /** Raw caller input, or a host's accepted `answerDialog()` answer, reached the hold (C-API-76). */
  hostAnswer(): void {
    if (this.inputBlocking) this.answered.answeredByHost();
  }
  /** Session closing owns all cancellation, including writes whose promises settle late. */
  dispose(): void {
    this.disposed = true;
    this.deadline.cancel();
    for (const attempt of this.attempts) attempt.cancel();
    this.episode = undefined;
    this.humanPrompt = undefined;
  }
  /** A candidate's admission, computed once per frame (C-TRUST-02); none for other views. */
  private observe(view: TrustView): TrustAdmission | undefined {
    this.answered.frame(view.kind === "candidate" ? view.key : undefined, this.episode);
    if (view.kind === "clear") this.release(true);
    else if (view.kind === "unknown" && this.episode) {
      leaveFrame(this.episode, view.gate === true);
      this.deadline.pause();
    }
    if (view.kind !== "candidate") return undefined;
    const automatic = this.autotrust || view.spec.answerPolicy === "always";
    const admission = automatic ? (this.hooks.admitAutomatic?.(view) ?? "answer") : "human";
    if (admission === "human") {
      // A prompt the adapter's check declined is no proof an earlier answer landed (C-TRUST-02).
      this.release(!automatic && view.valid);
      this.humanPrompt = view.spec.id;
      return admission;
    }
    if (this.episode?.candidate.key === view.key) {
      this.episode.lastIdentity = choiceIdentity(view);
      this.deadline.resume();
      return admission;
    }
    const blocked = this.blockedPrompt !== undefined;
    this.release(view.valid);
    // A gate that reappears must not inherit an earlier attempt's pending success.
    for (const attempt of this.attempts) {
      if (attempt.candidate.spec.id === view.spec.id) attempt.cancel();
    }
    const episode = newEpisode(view, blocked);
    this.episode = episode;
    this.arm(episode);
    return admission;
  }
  private arm(episode: Episode): void {
    episode.expired = false;
    this.deadline.start(gateBudgetMs, () => {
      episode.expired = true;
      episode.expiredIdentity = episode.lastIdentity;
      episode.blocked = true;
      episode.attempt?.cancel();
      episode.attempt = undefined;
      runContained(() => this.hooks.onStateChange?.());
    });
  }
  private release(cleared: boolean): void {
    this.deadline.cancel();
    this.episode?.attempt?.cancel(cleared);
    this.episode = undefined;
    this.humanPrompt = undefined;
  }
}

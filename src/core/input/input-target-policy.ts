/** Expiry policy for queued input held by an unfamiliar native target (C-API-76). */
export type InputTargetTimeoutPolicy = "default" | "never";

export type InputTargetTimeoutOptions = {
  /** Expiry for sends held on an unfamiliar screen. Defaults to ten minutes. */
  readonly inputTargetTimeout?: InputTargetTimeoutPolicy | undefined;
};

/** Explicit prompt target after first readiness. An unchecked prompt with a bounded startup wait
 * can also write after launch handoff when its own deadline expires. */
export type PromptInputTarget = "verified" | "force" | "unchecked";

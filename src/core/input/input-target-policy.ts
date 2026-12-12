/** Expiry policy for queued input held by an unfamiliar native target (C-API-76). */
export type InputTargetTimeoutPolicy = "default" | "never";

export type InputTargetTimeoutOptions = {
  /** Expiry for sends held on an unfamiliar screen. Defaults to ten minutes. */
  readonly inputTargetTimeout?: InputTargetTimeoutPolicy | undefined;
};

/** Composer verification policy for an explicit prompt after readiness. */
export type PromptInputTarget = "verified" | "force" | "unchecked";

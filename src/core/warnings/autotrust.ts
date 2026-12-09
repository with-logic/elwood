/**
 * The content-free diagnostic for a Codex workspace trust prompt that `autotrust` handed to a
 * person because Elwood could not verify the session's launch folder (PRD §5.4, §5.7, C-TRUST-02).
 */

export type AutotrustUnverifiedWarning = {
  readonly elwoodSessionId: string;
  readonly agent: "codex";
  readonly source: "lifecycle";
  readonly code: "autotrust_unverified";
  readonly severity: "warning";
  readonly message: string;
  readonly raw: "autotrust_unverified";
};

export function autotrustUnverifiedWarning(elwoodSessionId: string): AutotrustUnverifiedWarning {
  return Object.freeze({
    elwoodSessionId,
    agent: "codex",
    source: "lifecycle",
    code: "autotrust_unverified",
    severity: "warning",
    message:
      "Codex asked to trust a folder, but Elwood could not verify this session's launch folder, so autotrust did not answer. The session is blocked until someone answers the prompt in its terminal.",
    raw: "autotrust_unverified",
  });
}

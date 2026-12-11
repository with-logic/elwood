/** Bounded fallback when a Claude raw Enter has no submit hook (C-HOOK-11, PRD §5.7). */
export function rawStartUnconfirmedWarning(elwoodSessionId: string) {
  return {
    elwoodSessionId,
    agent: "claude",
    source: "lifecycle",
    severity: "warning",
    code: "raw_start_unconfirmed",
    raw: "raw_start_unconfirmed",
    message: "Claude did not confirm the raw submission before the observation deadline.",
  } as const;
}

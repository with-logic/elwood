/** Physical Enter evidence for Codex submission ordering (C-HOOK-15). */
export type SubmissionOrderEntry = {
  readonly normalizedPromptDigest: string;
  readonly priorTurnId: string | undefined;
  readonly enteredFromLiveStop: boolean;
  readonly overlaps: boolean;
  readonly canReuseNativeTurnId: boolean;
  readonly hasUntrackedPredecessor: boolean;
  readonly unconfirmedPredecessorDigests: readonly string[];
  readonly unseenAfterPriorTurn: number;
  unseenPredecessorStarts: number;
  awaitsStart: boolean;
  renderPhase: "predecessor" | "awaiting-work" | "successor" | undefined;
  writing?: { finishPredecessor?: () => void } | undefined;
  turnId?: string;
};

// Keep only digests, and bound an uninterrupted run of immediate submissions with no native identity.
// At capacity a submit echo alone cannot identify a successor; a distinct native start still can.
export const maxUnconfirmedPredecessors = 64;

/** An echo can identify this Enter only if none of its unresolved predecessors could match. */
export function identifiesSubmission(
  entry: SubmissionOrderEntry,
  normalizedPromptDigest: string,
): boolean {
  return (
    entry.normalizedPromptDigest === normalizedPromptDigest &&
    !entry.hasUntrackedPredecessor &&
    entry.unconfirmedPredecessorDigests.length < maxUnconfirmedPredecessors &&
    !entry.unconfirmedPredecessorDigests.includes(normalizedPromptDigest)
  );
}

/** Snapshot the predecessor at Enter. A working screen can precede its first native
 * turn ID. Only an Enter inside that turn's owning Stop can use the callback as evidence. */
export function physicalSubmission(
  normalizedPromptDigest: string,
  previous: SubmissionOrderEntry | undefined,
  working: boolean,
  priorTurnId: string | undefined,
  enteredFromLiveStop: boolean,
): SubmissionOrderEntry {
  const overlaps = working || previous !== undefined;
  let unconfirmedPredecessorDigests = previous?.unconfirmedPredecessorDigests ?? [];
  if (
    previous &&
    !previous.turnId &&
    unconfirmedPredecessorDigests.length < maxUnconfirmedPredecessors
  )
    unconfirmedPredecessorDigests = [
      ...unconfirmedPredecessorDigests,
      previous.normalizedPromptDigest,
    ];
  // The ordered rollout may still owe start records for earlier physical Enters. A
  // rendered-only turn can also account for the first native start we read.
  const unseenPredecessorStarts = previous
    ? previous.unseenPredecessorStarts + Number(!previous.turnId)
    : Number(working && !priorTurnId);
  const oneRenderedPredecessor =
    working && (!previous?.overlaps || previous.renderPhase === "successor");
  return {
    hasUntrackedPredecessor: previous?.hasUntrackedPredecessor ?? (working && !priorTurnId),
    unseenPredecessorStarts,
    unseenAfterPriorTurn: previous && !previous.turnId ? previous.unseenAfterPriorTurn + 1 : 0,
    unconfirmedPredecessorDigests,
    normalizedPromptDigest,
    priorTurnId,
    enteredFromLiveStop,
    // A second use of the same ID has no unique predecessor echo to compare.
    canReuseNativeTurnId:
      enteredFromLiveStop &&
      previous?.turnId !== undefined &&
      previous.turnId === priorTurnId &&
      previous.priorTurnId !== priorTurnId &&
      previous.normalizedPromptDigest !== normalizedPromptDigest &&
      !unconfirmedPredecessorDigests.length,
    overlaps,
    awaitsStart: overlaps,
    // A screen can distinguish a single successor after the observed predecessor ends.
    renderPhase: overlaps ? (oneRenderedPredecessor ? "predecessor" : undefined) : "awaiting-work",
  };
}

export type EndSource = "rendered" | "hook" | "clearance";

/** Which completion evidence can release a physical Enter that overlaps its predecessor. */
export function completesSuccessor(entry: SubmissionOrderEntry, source: EndSource): boolean {
  switch (source) {
    case "hook":
      return !entry.awaitsStart;
    case "rendered":
      return entry.renderPhase === "successor" || entry.enteredFromLiveStop;
    case "clearance":
      return entry.renderPhase === "successor";
  }
}

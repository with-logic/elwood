/** Keep starts already explained by an unmatched Codex submit out of paste attribution (C-API-31). */
const maxRetainedIds = 64;
const maxTurnIdCodeUnits = 128;

export class UnmatchedSubmitStarts {
  private readonly observedStarts = new Map<string, boolean>();
  private hasUnseenEviction = false;

  remember(turnId: string): void {
    if (turnId.length > maxTurnIdCodeUnits || this.observedStarts.has(turnId)) return;
    if (this.observedStarts.size === maxRetainedIds) {
      const [oldestId, observed] = this.observedStarts.entries().next().value!;
      this.observedStarts.delete(oldestId);
      // Its first start can still arrive. An unmatched start no longer proves
      // ownership, but an ordinary paste can still use its submit or screen evidence.
      if (!observed) this.hasUnseenEviction = true;
    }
    this.observedStarts.set(turnId, false);
  }

  excludesStart(turnId: string): boolean {
    if (this.observedStarts.has(turnId)) {
      this.observedStarts.set(turnId, true);
      return true;
    }
    return this.hasUnseenEviction || turnId.length > maxTurnIdCodeUnits;
  }
}

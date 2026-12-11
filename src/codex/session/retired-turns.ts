/** Keep delayed native evidence from reviving completed Codex turns (C-HOOK-15). */
const retainedTurnLimit = 64;

export class RetiredCodexTurns {
  private readonly ids: string[] = [];
  private unnamedEnds = 0;
  // Once an ID or unnamed ending falls outside the window, an unpaired Stop or
  // rollout start can belong to a forgotten turn. Require other ownership evidence.
  overflowed = false;

  get hasUnnamedEnd(): boolean {
    return this.unnamedEnds > 0;
  }

  has(turnId: string): boolean {
    return this.ids.includes(turnId);
  }

  remember(turnId: string | undefined): void {
    if (turnId === undefined) return;
    if (this.ids.length === retainedTurnLimit) {
      this.ids.shift();
      this.overflowed = true;
    }
    this.ids.push(turnId);
  }

  reuse(turnId: string): void {
    const index = this.ids.indexOf(turnId);
    if (index !== -1) this.ids.splice(index, 1);
  }

  rememberUnnamedEnd(): void {
    if (this.unnamedEnds === retainedTurnLimit) this.overflowed = true;
    else this.unnamedEnds++;
  }

  /** Verified root starts arrive in order and may still name a rendered predecessor. */
  nameUnnamedEnd(turnId: string): void {
    this.unnamedEnds--;
    this.remember(turnId);
  }
}

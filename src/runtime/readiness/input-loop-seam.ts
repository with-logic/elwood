/**
 * Simulate a CLI launch without input-loop readiness signals for the real-CLI backstop
 * proofs (PRD §5.3, C-API-76, C-E2E-42). The terminal and hook stream remain observable.
 */
let enabled = true;

export function inputLoopSignalsEnabled(): boolean {
  return enabled;
}

export function setInputLoopSignalsEnabledForTests(next: boolean): void {
  enabled = next;
}

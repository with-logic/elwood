/**
 * A test seam that hides the agent's native composer from trust clearance, so an answered
 * trust prompt is never confirmed: a real CLI then looks like a release whose composer Elwood
 * cannot read, and only the backstop's release lets held input go (PRD §5.4, C-API-76,
 * C-TRUST-01, C-E2E-50).
 */
import type { TrustClearance } from "./clearance.ts";

let hidden = false;

export function setTrustClearanceHiddenForTests(next: boolean): void {
  hidden = next;
}

export function resetTrustClearanceSeamForTests(): void {
  hidden = false;
}

/** The adapter's trust clearance, unless a test hides it. */
export function clearanceUnlessHidden(clearance: TrustClearance): TrustClearance {
  return (frame) => !hidden && clearance(frame);
}

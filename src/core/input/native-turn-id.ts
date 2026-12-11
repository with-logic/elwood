/** Bound native turn IDs kept for prompt attribution and queue ownership (C-API-70, C-HOOK-15). */
const maxNativeTurnIdCodeUnits = 128;

export function isTrackableNativeTurnId(turnId: string): boolean {
  return turnId.length > 0 && turnId.length <= maxNativeTurnIdCodeUnits;
}

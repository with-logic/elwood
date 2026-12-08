/**
 * Startup screen evidence for readiness-gate tests that do not exercise unrecognized startup
 * screens or the backstop's release (PRD §5.4, C-ATTN-11, C-API-76): no native, pre-input,
 * late-gate or refused screens and no wait of the adapter's own, every frame completed, and
 * reports dropped.
 */
export const noStartupScreens = {
  nativeStartupScreen: () => false,
  completed: () => true,
  report: () => undefined,
  refusedStartupScreen: () => false,
  ownStartupHold: () => false,
  preInputScreen: () => false,
  lateGateScreen: () => false,
} as const;

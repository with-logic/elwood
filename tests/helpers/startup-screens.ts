/**
 * Startup screen evidence for readiness-gate tests that do not exercise unrecognized or denylisted
 * startup screens or the backstop's release (PRD §5.4, C-ATTN-11, C-ATTN-14, C-API-76): no
 * native, pre-input, late-gate or denylisted screens and no wait of the adapter's own, every
 * frame completed, and reports dropped.
 */
export const noStartupScreens = {
  nativeStartupScreen: () => false,
  matchesStartupDenylist: () => false,
  signInScreen: () => false,
  completed: () => true,
  report: () => undefined,
  ownStartupHold: () => false,
  preInputScreen: () => false,
} as const;

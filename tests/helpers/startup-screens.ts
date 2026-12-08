/**
 * Startup screen evidence for readiness-gate tests that do not exercise unrecognized or denylisted
 * startup screens (PRD §5.4, C-ATTN-11, C-ATTN-14): no native or denylisted screens, every frame
 * completed, and reports dropped.
 */
export const noStartupScreens = {
  nativeStartupScreen: () => false,
  matchesStartupDenylist: () => false,
  completed: () => true,
  report: () => undefined,
} as const;

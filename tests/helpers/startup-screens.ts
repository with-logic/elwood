/**
 * Startup screen evidence for readiness-gate tests that do not exercise unrecognized or refused
 * startup screens (PRD §5.4, C-ATTN-11, C-ATTN-14): no native or refused screens, every frame
 * completed, and reports dropped.
 */
export const noStartupScreens = {
  nativeStartupScreen: () => false,
  refusedStartupScreen: () => false,
  completed: () => true,
  report: () => undefined,
} as const;

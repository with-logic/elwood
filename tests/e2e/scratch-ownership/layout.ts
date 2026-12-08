/** Names of private e2e scratch and their ownership files (PRD §12, C-E2E-40). */

export const ownedScratchPrefixes = {
  codexHome: "elwood_e2e_codex_home-",
  claudeConfig: "elwood_e2e_claude_config-",
  codexQuestions: "elwood_native_questions-",
  codexResponse: "elwood_native_response-",
  codexUpdate: "elwood_native_update-",
  claudeQuestions: "elwood_native_claude_questions-",
  claudeFirstLaunch: "elwood_e2e_claude_first_launch-",
  claudeTemp: "elwood_e2e_ct-",
  claudePinned: "elwood_pinned_claude-",
  codexPinned: "elwood_pinned_codex-",
  claudeLoopback: "ew-loopback-",
  codexProject: "elwood_e2e_codex-",
  claudeProject: "elwood_e2e_claude-",
  codexSandbox: "elwood_e2e_codex_sandbox-",
  codexVersion: "elwood_codex_version-",
  codexSeedHome: "elwood_seed_home-",
  codexUserHome: "elwood_e2e_user_home-",
  run: "elwood_e2e_run-",
  cleanupMarker: "elwood_e2e_marker_cleanup-",
  cleanupProcesses: "elwood_e2e_scratch_processes-",
} as const;

export type OwnedScratchPrefix = (typeof ownedScratchPrefixes)[keyof typeof ownedScratchPrefixes];

type ScratchReclaimer = "codex" | "claude" | "loopback";

const scratchReclaimer = {
  [ownedScratchPrefixes.codexHome]: "codex",
  [ownedScratchPrefixes.claudeConfig]: "claude",
  [ownedScratchPrefixes.codexQuestions]: "codex",
  [ownedScratchPrefixes.codexResponse]: "codex",
  [ownedScratchPrefixes.codexUpdate]: "codex",
  [ownedScratchPrefixes.claudeQuestions]: "claude",
  [ownedScratchPrefixes.claudeFirstLaunch]: "claude",
  [ownedScratchPrefixes.claudeTemp]: "claude",
  [ownedScratchPrefixes.claudePinned]: "claude",
  [ownedScratchPrefixes.codexPinned]: "codex",
  [ownedScratchPrefixes.claudeLoopback]: "loopback",
  [ownedScratchPrefixes.codexProject]: "codex",
  [ownedScratchPrefixes.claudeProject]: "claude",
  [ownedScratchPrefixes.codexSandbox]: "codex",
  [ownedScratchPrefixes.codexVersion]: "codex",
  [ownedScratchPrefixes.codexSeedHome]: "codex",
  [ownedScratchPrefixes.codexUserHome]: "codex",
  [ownedScratchPrefixes.run]: "codex",
  [ownedScratchPrefixes.cleanupMarker]: "codex",
  [ownedScratchPrefixes.cleanupProcesses]: "codex",
} as const satisfies Record<OwnedScratchPrefix, ScratchReclaimer>;

/** List the private scratch prefixes a caller is responsible for recovering. */
export function scratchPrefixesFor(reclaimer: ScratchReclaimer): readonly OwnedScratchPrefix[] {
  return Object.values(ownedScratchPrefixes).filter(
    (prefix) => scratchReclaimer[prefix] === reclaimer,
  );
}

export const scratchOwnerMarkerName = ".elwood-owner.json";

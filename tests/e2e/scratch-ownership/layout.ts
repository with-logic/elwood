/** Names of private e2e homes and their ownership files (PRD §12, C-E2E-40). */

export const ownedScratchPrefixes = {
  codexHome: "elwood_e2e_codex_home-",
  claudeConfig: "elwood_e2e_claude_config-",
} as const;

export type OwnedScratchPrefix = (typeof ownedScratchPrefixes)[keyof typeof ownedScratchPrefixes];

export const scratchOwnerMarkerName = ".elwood-owner.json";

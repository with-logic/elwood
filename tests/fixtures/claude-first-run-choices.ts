/** Claude first-party extension chooser examples and the recorded browser-tools prompt (PRD §5.4, C-CLAUDE-11/14/29, C-TRUST-01, C-ATTN-15). */
export const skillPrompt = "Load this skill?\n1. Yes, load this skill\n2. No";
export const pluginPrompt = "Do you trust the plugin?\n1. Yes, trust it\n2. No";

// Captured from a real claude session that wedged an embedded start.
export const browserPrompt = [
  "  ❯ 1. Yes, use my browser",
  "    2. No, keep browser tools off",
  "  Enter to confirm · Esc to keep browser tools off",
].join("\n");

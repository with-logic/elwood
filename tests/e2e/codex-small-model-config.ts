/**
 * The `config.toml` of a real-Codex e2e test that answers a few short turns: a small model at low
 * effort, and no update check, so no launch opens on Codex's update offer. Tests that prove the
 * update offer, or need another model or effort, write their own. Supports PRD §12.
 */
export const smallModelCodexConfig =
  'model = "gpt-6-luna"\nmodel_reasoning_effort = "low"\ncheck_for_update_on_startup = false\n';

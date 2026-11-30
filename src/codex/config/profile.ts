/**
 * Resolves the selected Codex 0.134+ profile file in the launched CLI’s home.
 * Implements PRD §5.3, C-API-23 and C-API-28.
 */
import { dirname } from "node:path";

// Codex refuses a --profile that is not a plain name, so other names cannot address a file.
const invalidProfileCharacter = /[^\w-]/;

/** Keep symlink-relative segments so the profile and root config resolve in the same home. */
export function codexProfileConfigPath(configPath: string, profile: string): string | undefined {
  if (invalidProfileCharacter.test(profile)) return undefined;
  return `${dirname(configPath)}/${profile}.config.toml`;
}

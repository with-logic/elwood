/**
 * Resolves Codex 0.134+ root keys across its selected profile file and config.toml.
 * Implements PRD §5.3, C-API-23 and C-API-28.
 */
import { dirname } from "node:path";
import { type CodexRootStringKey, rootCodexString } from "./toml-keys.ts";

type ConfiguredFileString = { readonly file: "profile" | "config"; readonly text: string };

// Codex refuses a --profile that is not a plain name, so other names cannot address a file.
const invalidProfileCharacter = /[^\w-]/;

/** The profile's root key wins when present. Read failures follow the caller's policy. */
export function configuredCodexFileString(
  configPath: string,
  profile: string | undefined,
  key: CodexRootStringKey,
  read: (path: string) => string | undefined,
): ConfiguredFileString | undefined {
  const readRoot = (path: string) => {
    const text = read(path);
    return text === undefined ? undefined : rootCodexString(text, key);
  };
  if (profile) {
    if (invalidProfileCharacter.test(profile)) return undefined;
    // Keep symlink-relative segments so the profile and root config resolve in the same home.
    const text = readRoot(`${dirname(configPath)}/${profile}.config.toml`);
    if (text !== undefined) return { file: "profile", text };
  }
  const text = readRoot(configPath);
  return text === undefined ? undefined : { file: "config", text };
}

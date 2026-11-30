/**
 * Enriches Codex picker rows with configured defaults and cached speed capabilities.
 * Codex 0.164 marks only the `(current)` row and names no default on screen.
 * Implements PRD §5.3 `isDefault`, §5.11 speed evidence, and C-API-23.
 */

import { elwoodError, errnoCode } from "../../core/errors.ts";
import type { AgentModelOption } from "../../core/models/rows.ts";
import { withCodexConfigLock } from "./lock.ts";
import { codexProfileConfigPath } from "./profile.ts";
import { readBoundedTextFile } from "./read.ts";
import { withCodexServiceTiers } from "./service-tiers.ts";
import { configuredCodexString, rootCodexString } from "./toml-keys.ts";

export type CodexModelConfig = {
  /** The launch-reported config.toml path, fixed once it can be read (C-CODEX-24). */
  readonly resolveConfigPath: (signal: AbortSignal) => Promise<string>;
  /** The selected profile when this launch supports the file-profile layout. */
  readonly fileProfile?: string | undefined;
};

/**
 * Marks the configured default once per listing. Lock each config file we read so a concurrent
 * picker switch's temporary write cannot appear as the default, even through a profile symlink.
 * A deadline or session close while waiting rejects without reading. Cached speed capabilities
 * come from a separate file and are added after releasing the config lock.
 */
export async function enrichCodexModels(
  options: readonly AgentModelOption[],
  signal: AbortSignal,
  { resolveConfigPath, fileProfile }: CodexModelConfig,
): Promise<readonly AgentModelOption[]> {
  // Resolved first: a report that cannot be read rejects without waiting for the lock.
  const path = await resolveConfigPath(signal);
  const model = await readLockedDefault(path, signal, fileProfile);
  return withCodexServiceTiers(markCodexDefault(options, model), path);
}

async function readLockedDefault(path: string, signal: AbortSignal, fileProfile?: string) {
  const readLocked = (config: string, getModel: (path: string) => string | undefined) =>
    withCodexConfigLock(config, async () => getModel(config), {
      signal,
      error: () => signal.reason,
    });
  if (fileProfile === undefined) return readLocked(path, configuredCodexModel);
  const profilePath = codexProfileConfigPath(path, fileProfile);
  if (profilePath === undefined) return undefined;
  const profileModel = await readLocked(profilePath, rootModel);
  return profileModel ?? readLocked(path, rootModel);
}

/** A rendered `(default)` marker (older Codex) wins; otherwise the configured row is it. */
export function markCodexDefault(
  options: readonly AgentModelOption[],
  configuredModel: string | undefined,
): readonly AgentModelOption[] {
  if (options.some((option) => option.isDefault)) return options;
  const defaultId = configuredModel?.toLowerCase();
  return options.map((option) =>
    option.id === defaultId ? { ...option, isDefault: true } : option,
  );
}

/** The default for a plain or legacy Codex launch, including a root-selected legacy profile. */
export function configuredCodexModel(path: string): string | undefined {
  const text = readConfig(path);
  return text === undefined ? undefined : configuredCodexString(text, "model");
}

function rootModel(path: string): string | undefined {
  const text = readConfig(path);
  return text === undefined ? undefined : (rootCodexString(text, "model") ?? undefined);
}

/** Only a missing file means "no config"; any other failure must not pass as one. */
function readConfig(path: string): string | undefined {
  try {
    return readBoundedTextFile(path);
  } catch (error) {
    throw elwoodError(
      "model_automation_failed",
      "Could not read the Codex config to find its default model.",
      { path, code: errnoCode(error) },
    );
  }
}

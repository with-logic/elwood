/** Create an isolated Claude config directory with first-launch onboarding pending (C-E2E-40). */
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { privateTempDir, removeAtExit, removeOrReport } from "../helpers/private-temp.ts";
import { parseGlobalConfig } from "./claude-global-config.ts";
import { userConfigDir } from "./claude-home.ts";
import { registerPrivateHome } from "./home-guard.ts";
import { markScratchOwner, ownedScratchPrefixes } from "./scratch-ownership/index.ts";
import { secureScratchRoot } from "./scratch-ownership/private-root.ts";

/** The global-config keys that mark onboarding done; without them Claude onboards again. */
const onboardingKeys = ["hasCompletedOnboarding", "lastOnboardingVersion", "theme"];

/**
 * Copies the suite's private config dir (`claude-home.ts`: the user's login without its
 * refresh token, and their global config) into a new one without the onboarding keys.
 */
export function firstLaunchConfigDir(): string {
  const suite = process.env["CLAUDE_CONFIG_DIR"];
  if (suite === undefined) throw new Error("claude-home.ts did not set CLAUDE_CONFIG_DIR");
  const dir = privateTempDir({
    prefix: ownedScratchPrefixes.claudeFirstLaunch,
    userHome: userConfigDir,
    label: "Claude config dir",
    root: secureScratchRoot(),
  });
  const release = registerPrivateHome(dir);
  try {
    markScratchOwner(dir);
    copyFileSync(join(suite, ".credentials.json"), join(dir, ".credentials.json"));
    const path = join(suite, ".claude.json");
    const global = parseGlobalConfig(readFileSync(path, "utf8"), path);
    for (const key of onboardingKeys) delete global[key];
    writeFileSync(join(dir, ".claude.json"), JSON.stringify(global), { mode: 0o600 });
  } catch (error) {
    release();
    removeOrReport(dir, "first-launch Claude config dir");
    throw error;
  }
  removeAtExit(dir, "first-launch Claude config dir");
  return dir;
}

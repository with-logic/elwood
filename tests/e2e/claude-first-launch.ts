/** Create an isolated Claude config directory with first-launch onboarding pending (C-E2E-40). */
import { copyFileSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { privateTempDir, removeOrReport } from "../helpers/private-temp.ts";
import { parseGlobalConfig } from "./claude-global-config.ts";
import { userConfigDir } from "./claude-home.ts";
import { registerPrivateHome } from "./home-guard.ts";
import { markScratchOwner, ownedScratchPrefixes } from "./scratch-ownership/index.ts";
import { secureScratchRoot } from "./scratch-ownership/private-root.ts";

/** The global-config keys that mark onboarding done; without them Claude onboards again. */
const onboardingKeys = ["hasCompletedOnboarding", "lastOnboardingVersion", "theme"];

/** Environment for the launch: the private config dir, and no terminal Claude could set up. */
export type FirstLaunch = {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Removes the config dir. Call it only once the session is confirmed stopped. */
  dispose(): void;
  /** Keeps the config dir, which a Claude still running may use, and fails the run with it. */
  keep(): void;
};

/**
 * Copies the suite's private config dir (`claude-home.ts`: the user's login without its
 * refresh token, and their global config) into a new one without the onboarding keys.
 */
export function firstLaunch(): FirstLaunch {
  const suite = process.env["CLAUDE_CONFIG_DIR"];
  if (suite === undefined) throw new Error("claude-home.ts did not set CLAUDE_CONFIG_DIR");
  const dir = privateTempDir({
    prefix: ownedScratchPrefixes.claudeFirstLaunch,
    userHome: userConfigDir,
    label: "Claude config dir",
    root: secureScratchRoot(),
  });
  const release = registerPrivateHome(dir);
  const dispose = () => {
    release();
    removeOrReport(dir, "first-launch Claude config dir");
  };
  try {
    markScratchOwner(dir);
    copyFileSync(join(suite, ".credentials.json"), join(dir, ".credentials.json"));
    const path = join(suite, ".claude.json");
    const global = parseGlobalConfig(readFileSync(path, "utf8"), path);
    for (const key of onboardingKeys) delete global[key];
    writeFileSync(join(dir, ".claude.json"), JSON.stringify(global), { mode: 0o600 });
  } catch (error) {
    dispose();
    throw error;
  }
  const terminalDetectionKeys = [
    "TERM_PROGRAM",
    "ALACRITTY_SOCKET",
    "ALACRITTY_WINDOW_ID",
    "ALACRITTY_LOG",
  ];
  const env = {
    CLAUDE_CONFIG_DIR: dir,
    ...Object.fromEntries(terminalDetectionKeys.map((key) => [key, undefined])),
  };
  const keep = () => {
    release();
    process.exitCode = 1;
    writeSync(
      2,
      `Kept the e2e first-launch Claude config dir ${JSON.stringify(dir)}: its Claude may still run\n`,
    );
  };
  return { env, dispose, keep };
}

/**
 * Child-process harness for the e2e Claude config dir tests (`tests/e2e/claude-home.ts`,
 * PRD §12, C-E2E-23): loads the module in a fresh process, the way the e2e runner does,
 * and reports what its private dir held; plus a fake user config dir to seed it from.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isRecord, isString, isStringArray } from "../../src/core/predicates.ts";
import { afterQuietPeriod, fixtureEnvironmentScanPrelude } from "./e2e-fixture-environments.ts";
import { fakeKeychain } from "./fake-keychain.ts";

const claudeHomeModule = resolve(import.meta.dirname, "../e2e/claude-home.ts");

export type Seen = {
  readonly dir: string;
  readonly env: string;
  readonly user: string;
  readonly global: string;
  readonly entries: readonly string[];
  readonly credentials: string | null;
  readonly credentialsMode: number | null;
  readonly config: string | null;
  readonly catalog: string | null;
  /** `CLAUDE_SECURESTORAGE_CONFIG_DIR` as the child's Claudes would inherit it. */
  readonly storage: string | null;
  /** The private temp root the module made, and `CLAUDE_CODE_TMPDIR` as Claude inherits it. */
  readonly claudeTemp: string;
  readonly claudeTempEnv: string | null;
  /** Whether that temp root existed, empty, while the child ran. */
  readonly claudeTempEmpty: boolean;
};

const script = `
  import { existsSync, readdirSync, readFileSync, statSync, writeSync } from "node:fs";
  import { join } from "node:path";
  const m = await import(${JSON.stringify(claudeHomeModule)});
  const dir = m.defaultClaudeConfigDir;
  const read = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : null);
  const login = join(dir, ".credentials.json");
  // The parent needs the full report even if the scenario immediately kills this process.
  writeSync(1, JSON.stringify({
    dir, env: process.env.CLAUDE_CONFIG_DIR, user: m.userConfigDir, global: m.userGlobalConfig,
    entries: readdirSync(dir).sort(),
    credentials: read(".credentials.json"),
    credentialsMode: existsSync(login) ? statSync(login).mode & 0o777 : null,
    config: read(".claude.json"),
    catalog: read("cache/model-catalog/catalog.json"),
    storage: process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR ?? null,
    claudeTemp: m.defaultClaudeTempDir,
    claudeTempEnv: process.env.CLAUDE_CODE_TMPDIR ?? null,
    claudeTempEmpty: existsSync(m.defaultClaudeTempDir) && readdirSync(m.defaultClaudeTempDir).length === 0,
  }) + "\\n");`;

/**
 * A child process that loads the module with `env` over a clean Claude environment. Its
 * keychain is an empty fake one unless `env` names another (`fake-keychain.ts`).
 * `abandoned` kills the worker after its report. `after-quiet-period` advances its
 * clock before import. `keep-homes` cancels removal before a normal exit. `fixturePids` makes the named real Linux launch environments
 * visible alongside the child’s own. `prelude` runs before the home module loads.
 */
export function runChild(
  env: Readonly<Record<string, string>>,
  {
    scenario,
    prelude = "",
    fixturePids,
  }: {
    readonly scenario?: "abandoned" | "after-quiet-period" | "keep-homes";
    readonly prelude?: string;
    readonly fixturePids?: readonly number[];
  } = {},
) {
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  delete childEnv["ELWOOD_E2E_USER_CLAUDE_CONFIG_DIR"];
  delete childEnv["CLAUDE_CONFIG_DIR"];
  delete childEnv["ELWOOD_E2E_USER_CLAUDE_STORAGE_SETTING"];
  delete childEnv["CLAUDE_SECURESTORAGE_CONFIG_DIR"];
  delete childEnv["CLAUDE_CODE_TMPDIR"];
  const securityBin = env["ELWOOD_E2E_SECURITY_BIN"] ?? fakeKeychain().bin;
  Object.assign(childEnv, env, { ELWOOD_E2E_SECURITY_BIN: securityBin });
  const clock = scenario === "after-quiet-period" ? afterQuietPeriod : "";
  const exit = scenario === "abandoned" ? 'process.kill(process.pid, "SIGKILL");' : "";
  const keep = scenario === "keep-homes" ? "m.keepClaudeHomes();" : "";
  const code = [
    fixtureEnvironmentScanPrelude(fixturePids),
    prelude,
    clock,
    script,
    keep,
    exit,
  ].join("\n");
  return spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], {
    env: childEnv,
    encoding: "utf8",
    timeout: 10_000,
  });
}

/** What a child process that loads the module saw in its private dir, given `env`. */
export function childClaudeHome(env: Readonly<Record<string, string>>): Seen {
  const run = runChild(env);
  if (run.status !== 0) throw new Error(`claude-home child exited ${run.status}: ${run.stderr}`);
  return parseSeen(run.stdout);
}

/** The child's report, checked field by field against `Seen`. */
export function parseSeen(text: string): Seen {
  const report: unknown = JSON.parse(text);
  if (!isRecord(report)) throw new Error("claude-home child reported no object");
  const field = <T>(key: keyof Seen, valid: (value: unknown) => value is T): T => {
    const value = report[key];
    if (!valid(value)) throw new Error(`claude-home child reported a malformed ${key}`);
    return value;
  };
  const isStringOrNull = (value: unknown): value is string | null =>
    value === null || isString(value);
  return {
    dir: field("dir", isString),
    env: field("env", isString),
    user: field("user", isString),
    global: field("global", isString),
    entries: field("entries", isStringArray),
    credentials: field("credentials", isStringOrNull),
    credentialsMode: field(
      "credentialsMode",
      (value): value is number | null => value === null || typeof value === "number",
    ),
    config: field("config", isStringOrNull),
    catalog: field("catalog", isStringOrNull),
    storage: field("storage", isStringOrNull),
    claudeTemp: field("claudeTemp", isString),
    claudeTempEnv: field("claudeTempEnv", isStringOrNull),
    claudeTempEmpty: field(
      "claudeTempEmpty",
      (value): value is boolean => typeof value === "boolean",
    ),
  };
}

/** Every file under `dir` with its contents, to show a dir is unchanged. */
export function tree(dir: string): Readonly<Record<string, string>> {
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();
  return Object.fromEntries(
    files
      .filter((name) => statSync(join(dir, name)).isFile())
      .map((name) => [name, readFileSync(join(dir, name), "utf8")]),
  );
}

export const login = {
  claudeAiOauth: {
    accessToken: "access",
    expiresAt: 1,
    refreshToken: "refresh",
    refreshTokenExpiresAt: 2,
    scopes: ["user:inference"],
  },
  mcpOAuth: { server: { accessToken: "mcp" } },
};
export const seeded = { theme: "dark", hasCompletedOnboarding: true };

/** A user Claude config dir with a login, a global config, settings, and a catalog. */
export function userConfig(dir: string, globalConfig = join(dir, ".claude.json")): void {
  mkdirSync(join(dir, "cache", "model-catalog"), { recursive: true });
  writeFileSync(join(dir, ".credentials.json"), JSON.stringify(login));
  writeFileSync(
    globalConfig,
    JSON.stringify({
      projects: { "/work": {} },
      mcpServers: { s: {} },
      bypassPermissionsModeAccepted: true,
      fullscreenBootPending: { "1": { version: "2.1.332" } },
      fullscreenBootStrikes: { count: 1, version: "2.1.332" },
      fullscreenAutoDisabled: { version: "2.1.332" },
      theme: "dark",
    }),
  );
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ model: "opus" }));
  writeFileSync(join(dir, "cache", "model-catalog", "catalog.json"), "[]");
}

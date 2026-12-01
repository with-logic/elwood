/** Native worker fixtures for e2e Codex home ownership (PRD §12, C-E2E-40). */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fixtureEnvironments } from "./e2e-fixture-environments.ts";
import { tempDir } from "./tmp.ts";

const homeModule = new URL("../e2e/codex-home.ts", import.meta.url).href;
export const afterQuietPeriod = "Date.now = () => new Date().getTime() + 7 * 60 * 60 * 1_000;";

export function childEnv(tmpdir: string, userHome = tempDir("e2e-codex-user-")): NodeJS.ProcessEnv {
  return { ...process.env, TMPDIR: tmpdir, ELWOOD_E2E_USER_CODEX_HOME: userHome };
}

type ChildOptions = {
  readonly prelude?: string;
  readonly body?: string;
  readonly fixturePids?: readonly number[];
};

/** Install scanner fixtures and setup before importing the home, then run the optional body. */
export function childArgs({
  body = "",
  prelude = "",
  fixturePids,
}: ChildOptions = {}): readonly string[] {
  return [
    "--no-warnings",
    "--input-type=module",
    "-e",
    `${fixtureEnvironments(fixturePids)}
     ${prelude}
     const { writeSync } = await import("node:fs");
     const { defaultCodexHome } = await import(${JSON.stringify(homeModule)});
     writeSync(1, defaultCodexHome + "\\n");
     ${body}`,
  ];
}

export function startAndExit(env: NodeJS.ProcessEnv, options?: ChildOptions) {
  return spawnSync(process.execPath, childArgs(options), {
    env,
    encoding: "utf8",
    timeout: 10_000,
  });
}

export function abandonHome(env: NodeJS.ProcessEnv): string {
  const dieWithFixture = `
    const { writeFileSync } = await import("node:fs");
    writeFileSync(defaultCodexHome + "/synthetic-state", "fixture");
    process.kill(process.pid, "SIGKILL");
  `;
  const owner = startAndExit(env, { body: dieWithFixture });
  if (owner.error) throw owner.error;
  if (owner.signal !== "SIGKILL") throw new Error(`owner did not die by SIGKILL: ${owner.stderr}`);
  const abandoned = owner.stdout.trim();
  if (!existsSync(join(abandoned, "synthetic-state"))) throw new Error("owner left no fixture");
  return abandoned;
}

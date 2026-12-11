/** Invoke the installed-style entrypoint with a test preload at the adapter boundary (PRD §12A). */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../../../dist/cli/entry.js", import.meta.url));
const sessionPreload = fileURLToPath(new URL("./session-preload.mjs", import.meta.url));

export function invoke(
  cwd: string,
  args: readonly string[],
  options: { preload?: string; env?: NodeJS.ProcessEnv; expectedStatus?: number } = {},
) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("ELWOOD_")),
  );
  const result = spawnSync(
    process.execPath,
    ["--no-warnings", "--import", options.preload ?? sessionPreload, entry, ...args],
    { cwd, env: { ...env, ...options.env }, encoding: "utf8", input: "", timeout: 15_000 },
  );
  if (result.error) throw result.error;
  if (result.status !== (options.expectedStatus ?? 0)) {
    throw new Error(`CLI exited ${result.status}: ${result.stderr}\n${result.stdout}`);
  }
  return result;
}

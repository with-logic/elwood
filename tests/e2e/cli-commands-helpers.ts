/** Run compiled CLI auto-mode and rejected-turn cases (PRD §12A.2, C-CLI-05/28). */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { e2eTimeoutMs } from "./helpers.ts";

export type Invocation = {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

const entryPath = fileURLToPath(new URL("../../dist/cli/entry.js", import.meta.url));

export function parse<T>(result: Invocation, expectedStatus = 0): T {
  if (result.status !== expectedStatus) throw new Error(result.stderr);
  if (result.stdout.includes("\u001b"))
    throw new Error("Structured stdout contains terminal escapes.");
  return JSON.parse(result.stdout) as T;
}

export async function invoke(args: readonly string[], cwd: string): Promise<Invocation> {
  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entryPath, ...args], {
      cwd,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let killTimer: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGINT");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    }, e2eTimeoutMs);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.once("error", reject);
    child.once("close", (status) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (timedOut) reject(new Error(`CLI timed out: ${stderr}`));
      else resolve({ status, stdout, stderr });
    });
    child.stdin.end();
  });
}

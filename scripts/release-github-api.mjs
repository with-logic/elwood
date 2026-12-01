/** Read evidence for the exact release commit from the GitHub Actions API (PRD §12). */
import { spawnSync } from "node:child_process";

// Cap an individual network call so polling can still honor the overall CI deadline.
const requestTimeoutMs = 10_000;
const rateLimitFallbackMs = 60_000;

export class RetryableGitHubApiError extends Error {
  constructor(stage, reason, delayMs = 0) {
    super(`GitHub ${reason} while reading ${stage}`);
    this.delayMs = delayMs;
  }
}

function header(block, name) {
  return block
    .split(/\r?\n/u)
    .find((line) => line.toLowerCase().startsWith(`${name}:`))
    ?.slice(name.length + 1)
    .trim();
}

function seconds(value) {
  return /^\d+$/u.test(value ?? "") && Number.isSafeInteger(Number(value))
    ? Number(value) * 1_000
    : undefined;
}

function retryDelay(headers, exhausted) {
  const after = seconds(header(headers, "retry-after"));
  if (after !== undefined) return after;
  const reset = exhausted ? seconds(header(headers, "x-ratelimit-reset")) : undefined;
  return reset === undefined ? rateLimitFallbackMs : Math.max(0, reset - Date.now());
}

/** Fetch JSON with gh and retain only allowlisted HTTP retry evidence. */
export function fetchGitHubApi(endpoint, fields, remainingMs) {
  const args = ["api", "--include", "--method", "GET", endpoint];
  for (const [key, value] of Object.entries(fields)) args.push("-f", `${key}=${value}`);
  const stage = endpoint.endsWith("/jobs") ? "coverage jobs" : "the CI run";
  const result = spawnSync("gh", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    killSignal: "SIGKILL",
    timeout: Math.max(1, Math.min(requestTimeoutMs, Math.ceil(remainingMs))),
  });
  if (result.error?.code === "ETIMEDOUT")
    throw new RetryableGitHubApiError(stage, "request timed out");
  const stdout = result.stdout ?? "";
  const separator = /\r?\n\r?\n/u.exec(stdout);
  const headers = separator ? stdout.slice(0, separator.index) : "";
  const content = separator ? stdout.slice(separator.index + separator[0].length) : "";
  const status = Number(/^HTTP\/\S+ (\d{3})\b/u.exec(headers)?.[1]);
  if (result.status !== 0) {
    const exhausted = header(headers, "x-ratelimit-remaining") === "0";
    const rateLimited =
      status === 429 ||
      (status === 403 &&
        (exhausted ||
          header(headers, "retry-after") !== undefined ||
          /secondary rate limit/u.test(content)));
    if (rateLimited)
      throw new RetryableGitHubApiError(
        stage,
        `rate limit (HTTP ${status})`,
        retryDelay(headers, exhausted),
      );
    if (status === 408 || (status >= 500 && status < 600))
      throw new RetryableGitHubApiError(stage, `HTTP ${status}`);
    throw new Error(`GitHub CLI could not read ${stage}.`);
  }

  try {
    return JSON.parse(content);
  } catch {
    throw new Error(`GitHub returned invalid JSON for ${stage}.`);
  }
}

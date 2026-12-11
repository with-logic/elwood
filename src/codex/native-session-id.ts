/** Codex conversation IDs are opaque, nonblank strings. */
export function isCodexNativeSessionId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

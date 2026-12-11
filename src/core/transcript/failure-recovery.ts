/**
 * Stop a watcher after unexpected transcript processing fails (PRD §5.4 and §5.7).
 * This covers a periodic poll or a synchronous write-boundary scan. Both the final
 * drain and the failure callback may invoke listeners, so each is contained.
 */
export function stopTranscriptAfterFailure(
  watcher: { finish(): void; stop(): void },
  onFailure: ((error: unknown) => void) | undefined,
  error: unknown,
): void {
  try {
    watcher.finish();
  } catch {
    watcher.stop(); // finish() threw mid-drain: still guarantee the timer is cleared
  }
  try {
    onFailure?.(error);
  } catch {} // a diagnostic listener bug must not resurrect the failure
}

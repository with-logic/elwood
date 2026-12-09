/** Bound optional native workspace proof without blocking session startup (PRD §5.5). */

// Allow routine local metadata reads while limiting how long optional proof can delay launch.
const trustEvidenceWaitMs = 500;

/**
 * Resolve undefined on expiry or cancellation and signal the collector to stop.
 * Pre-cancelled calls skip collection. Native filesystem calls in flight may finish later.
 * With `alongside`, work the caller waits for anyway, expiry also waits for it to settle, so
 * proof that finishes first is kept without delaying the caller (C-TRUST-02).
 */
export async function boundedTrustEvidence<T>(
  collect: (signal: AbortSignal) => Promise<T>,
  cancellation?: AbortSignal,
  alongside?: Promise<unknown>,
): Promise<T | undefined> {
  if (cancellation?.aborted) return undefined;
  const stop = new AbortController();
  const expired = Promise.withResolvers<undefined>();
  const expire = () => {
    // Publish expiry first so an abort listener's rejection cannot win the race.
    expired.resolve(undefined);
    stop.abort();
  };
  const timer = setTimeout(
    alongside ? () => void alongside.then(expire, expire) : expire,
    trustEvidenceWaitMs,
  );
  cancellation?.addEventListener("abort", expire, { once: true });
  try {
    return await Promise.race([collect(stop.signal), expired.promise]);
  } finally {
    clearTimeout(timer);
    cancellation?.removeEventListener("abort", expire);
  }
}

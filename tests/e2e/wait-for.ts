/**
 * Polls a reading until it yields a value, for the real-agent e2e tests (PRD §12). Kept
 * apart from `helpers.ts` so the bounded steps built on it load without the e2e harness.
 */

import { e2eTimeoutMs } from "./timeout.ts";

/**
 * Polls `read` every 250 ms until it yields a value, which it returns. `undefined` and `false` both
 * mean "not yet", so a condition can be read as a plain boolean. Any other value ends the wait,
 * `null` included: a reading that may return `null` before its value must map it to `undefined`.
 */
export async function waitFor<T>(
  read: () => T | false | undefined | Promise<T | false | undefined>,
  label: string,
  timeoutMs = e2eTimeoutMs,
): Promise<Exclude<T, false | undefined>> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await read();
    if (isWaitComplete(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

/** A reading that ends the wait: neither `undefined` nor `false`. */
function isWaitComplete<T>(value: T | false | undefined): value is Exclude<T, false | undefined> {
  return value !== undefined && value !== false;
}

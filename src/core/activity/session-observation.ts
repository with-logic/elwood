/** Private inputs for stateful activity observers (PRD §5.4, §7A.4). */
import type { ElwoodActivityEvent } from "./index.ts";

type ActivityHandler = (event: ElwoodActivityEvent) => unknown;
type ActivitySource = { on(event: "activity", handler: ActivityHandler): () => void };
/** For one synchronous delivery, a missing entry passes the original event to the session.
 * False suppresses private observation. An event supplies the session's isolated projection. */
export const sessionActivityInputs = new WeakMap<object, ElwoodActivityEvent | false>();

/** Detach the reader's JSON projection before public callbacks can change it. Populate the
 * copy iteratively so deeply nested raw fields within the record size limit stay readable. */
export function setSessionActivityInput(
  event: ElwoodActivityEvent,
  authorizesSessionActions: boolean,
): void {
  if (!authorizesSessionActions) {
    sessionActivityInputs.set(event, false);
    return;
  }
  const copy = { ...event };
  const pending: object[] = [copy];
  for (const node of pending) {
    const entries: [string, unknown][] = Object.entries(node);
    for (const [key, child] of entries) {
      if (child === null || typeof child !== "object") continue;
      const detached = Array.isArray(child) ? [...child] : { ...child };
      Object.defineProperty(node, key, { value: detached });
      pending.push(detached);
    }
  }
  sessionActivityInputs.set(event, copy);
}

export function onSessionActivity(source: ActivitySource, handler: ActivityHandler) {
  return source.on("activity", (event) => {
    const input = sessionActivityInputs.get(event);
    return input === false ? undefined : handler(input ?? event);
  });
}

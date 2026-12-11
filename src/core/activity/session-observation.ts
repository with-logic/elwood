/** Private inputs for stateful activity observers (PRD §5.4, §7A.4). */
import type { ElwoodActivityEvent } from "./index.ts";

type ActivityHandler = (event: ElwoodActivityEvent) => unknown;
type ActivitySource = { on(event: "activity", handler: ActivityHandler): () => void };
/** The reader supplies a private input for one synchronous public event delivery.
 * A safely readable record without current-session authority has no private input. */
export const sessionActivityInputs = new WeakMap<object, ElwoodActivityEvent | false>();

export function onSessionActivity(source: ActivitySource, handler: ActivityHandler) {
  return source.on("activity", (event) => {
    const input = sessionActivityInputs.get(event);
    return input === false ? undefined : handler(input ?? event);
  });
}

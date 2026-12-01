/** One content-free diagnostic for a failing delivery receipt listener (PRD §5.4, C-API-73). */
import type { ElwoodAgentKind } from "../activity/index.ts";

export type DeliveryObserverFailedWarning = {
  readonly elwoodSessionId: string;
  readonly agent: ElwoodAgentKind;
  readonly source: "lifecycle";
  readonly code: "delivery_observer_failed";
  readonly severity: "warning";
  readonly message: "A delivery receipt listener failed.";
  readonly raw: "delivery_observer_failed";
};

export function deliveryObserverFailedWarning(
  elwoodSessionId: string,
  agent: ElwoodAgentKind,
): DeliveryObserverFailedWarning {
  return Object.freeze({
    elwoodSessionId,
    agent,
    source: "lifecycle",
    code: "delivery_observer_failed",
    severity: "warning",
    message: "A delivery receipt listener failed.",
    raw: "delivery_observer_failed",
  });
}

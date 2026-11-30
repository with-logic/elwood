/** The `delivery` receipt for one low-level send with a caller ID (PRD §5.4, C-API-73). */
import type { ElwoodAgentKind } from "../activity/index.ts";

/** Why Elwood could not confirm that the CLI took a send. */
export type ElwoodDeliveryUnconfirmedReason = "untracked" | "unattributed" | "timeout";

export type ElwoodDeliveryOutcome =
  | { readonly outcome: "delivered"; readonly turnId: string }
  | { readonly outcome: "unconfirmed"; readonly reason: ElwoodDeliveryUnconfirmedReason };

export type ElwoodDeliveryEvent = {
  readonly elwoodSessionId: string;
  readonly agent: ElwoodAgentKind;
  readonly sendId: string;
} & ElwoodDeliveryOutcome;

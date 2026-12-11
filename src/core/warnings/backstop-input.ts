/** Public type for the retired startup backstop diagnostic (PRD §5.7, C-API-77). */
import type { ElwoodAgentKind } from "../activity/index.ts";
export type BackstopInputUnconfirmedWarning = {
  readonly elwoodSessionId: string;
  readonly agent: ElwoodAgentKind;
  readonly source: "lifecycle";
  readonly code: "backstop_input_unconfirmed";
  readonly severity: "warning";
  readonly message: string;
  readonly raw: "backstop_input_unconfirmed";
};

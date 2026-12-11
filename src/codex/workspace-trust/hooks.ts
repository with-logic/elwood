/** The workspace trust hooks a Codex session hands its startup responder (C-TRUST-01, C-TRUST-02). */
import type { ReportUnverifiedTrust, TrustAdmission } from "../../core/trust/types.ts";
import type { TrustCandidate } from "../../core/trust/view.ts";
import type { ElwoodWarningEvent } from "../../core/types.ts";
import {
  autotrustUnverifiedWarning,
  createUnverifiedTrustReporter,
} from "../../core/warnings/autotrust.ts";
import { cachedLiveSnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { codexAutotrustAdmission } from "./autotrust-admission.ts";
import { isCodexAgentCommandCenter } from "./command-center-frame.ts";
import type { CodexLaunchTrustEvidence } from "./launch-evidence.ts";
import { trackWorkspacePreludeInput } from "./prelude-input.ts";

export type CodexWorkspaceTrustHooks = {
  readonly prelude: ReturnType<typeof trackWorkspacePreludeInput>;
  /** Whether a workspace prompt names the launch target, for automatic answers (C-TRUST-02). */
  readonly admitAutomatic: (view: TrustCandidate) => TrustAdmission;
  readonly onUnverified?: ReportUnverifiedTrust;
  readonly onTakeover: () => void;
  /** Codex shows its Agent Command Center, where Back on a workspace prompt leads (C-API-76). */
  readonly commandCenterShown: () => boolean;
};

/** `launched.trustEvidence` is the launch evidence, or undefined when it is unavailable. */
export function codexWorkspaceTrust(
  elwoodSessionId: string,
  terminal: () => ElwoodTerminal,
  launched: { readonly trustEvidence: CodexLaunchTrustEvidence | undefined },
  warnings: { emitWarnings(warnings: readonly ElwoodWarningEvent[]): void },
): Omit<CodexWorkspaceTrustHooks, "onTakeover"> {
  const warn = () => warnings.emitWarnings([autotrustUnverifiedWarning(elwoodSessionId)]);
  return {
    prelude: trackWorkspacePreludeInput(terminal),
    onUnverified: createUnverifiedTrustReporter(elwoodSessionId, warnings),
    admitAutomatic: codexAutotrustAdmission(terminal, launched.trustEvidence, warn),
    commandCenterShown: () => isCodexAgentCommandCenter(cachedLiveSnapshot(terminal())),
  };
}

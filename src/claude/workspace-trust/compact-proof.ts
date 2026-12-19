/** Keep compact trust automation tied to the native menu and the checked launch scope. */
import { isClaudeCompactWorkspaceHeading } from "../../core/trust/allowlist.ts";
import { boundedTrustEvidence } from "../../core/trust/evidence-deadline.ts";
import type { TrustWriter } from "../../core/trust/types.ts";
import { settledPtySnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { createClaudeWorkspaceTrustMenuMatcher } from "./menu.ts";
import type { ClaudeLaunchTrustEvidence } from "./target.ts";

export type CompactWorkspaceProof = {
  matches: () => boolean;
  guard: (text: string, write: TrustWriter) => TrustWriter;
};

export function createCompactWorkspaceTrustVerifier(
  evidence: ClaudeLaunchTrustEvidence | undefined,
  readTerminal: () => ElwoodTerminal,
): CompactWorkspaceProof | undefined {
  if (!evidence) return undefined;
  const match = createClaudeWorkspaceTrustMenuMatcher(evidence.scope);
  const checkedFrame = () => {
    const terminal = readTerminal();
    const frame = settledPtySnapshot(terminal);
    return frame && match(terminal, frame) ? frame : undefined;
  };
  return {
    matches: () => checkedFrame() !== undefined,
    guard: (text, write) => {
      if (!text.split("\n").some(isClaudeCompactWorkspaceHeading)) return write;
      return async (keys, cancelled) => {
        const frame = checkedFrame();
        const current = frame && (await boundedTrustEvidence(evidence.isCurrent, cancelled));
        if (cancelled?.aborted) return;
        if (!current || frame !== checkedFrame() || !evidence.sameDirectories())
          throw new Error("Claude workspace trust proof changed");
        await write(keys, cancelled);
      };
    },
  };
}

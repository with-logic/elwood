/**
 * Codex workspace trust hooks whose launch-folder check admits every folder. Responder tests whose
 * prompts name no folder use them to exercise answering itself; C-TRUST-02's session tests cover
 * the check (tests/codex/session-autotrust-folder.test.ts).
 */
import type { CodexWorkspaceTrustHooks } from "../../src/codex/workspace-trust/hooks.ts";

export const launchFolderAdmitted: CodexWorkspaceTrustHooks = {
  prelude: { record: () => undefined, consumePendingClaim: () => false, end: () => undefined },
  admitAutomatic: () => "answer",
  onTakeover: () => undefined,
  commandCenterShown: () => false,
};

/** Native Codex model and effort persistence checks for PRD §12 and C-CODEX-14. */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The canary worker runs this check inside its test.
import assert from "node:assert/strict";
import type { RunningStage } from "../../../scripts/canary/stages.ts";
import { rootModelAssignmentLines } from "../codex-default.ts";
import type { CodexScenarioContext } from "../survey/codex-survey.ts";
import { verifyCompaction } from "./compact.ts";
import { verifyModelPicker } from "./live-smoke.ts";

/** Verify the private home’s defaults through listing and switching, then compact the conversation. */
export async function verifyCodexModelAndCompaction(
  { session, sandbox }: CodexScenarioContext,
  mark: (stage: RunningStage) => void,
): Promise<void> {
  const before = rootModelAssignmentLines(sandbox.configPath);
  await verifyModelPicker(session, mark);
  assert.deepEqual(
    rootModelAssignmentLines(sandbox.configPath),
    before,
    "Codex changed its saved defaults",
  );
  await verifyCompaction(session, "codex", mark);
}

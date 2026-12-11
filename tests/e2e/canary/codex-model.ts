/** Native Codex model and effort persistence checks for PRD §12 and C-CODEX-14. */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The canary worker runs this check inside its test.
import assert from "node:assert/strict";
import type { RunningStage } from "../../../scripts/canary/stages.ts";
import { rootModelKeys } from "../codex-default.ts";
import type { CodexScenarioContext } from "../survey/codex-survey.ts";
import { verifyCompaction } from "./compact.ts";
import { verifyModelPicker } from "./live-smoke.ts";

/** Check the private home's defaults before listing and after switching and relisting. */
export async function verifyCodexModelPicker(
  { session, sandbox }: CodexScenarioContext,
  mark: (stage: RunningStage) => void,
): Promise<void> {
  const before = rootModelKeys(sandbox.configPath);
  await verifyModelPicker(session, mark);
  assert.deepEqual(rootModelKeys(sandbox.configPath), before, "Codex changed its saved defaults");
  await verifyCompaction(session, "codex", mark);
}

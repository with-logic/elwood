/** Live assertions for a canary worker's supplied session and project (PRD §12, C-E2E-57). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The worker calls these assertions inside its Node test.
import assert from "node:assert/strict";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { RunningStage } from "../../../scripts/canary/stages.ts";
import type { E2eSession } from "../session-events.ts";

/** Check outcomes that need the survey session or its scratch project before cleanup (§12). */
export function withLiveSmoke<
  C extends { readonly session: E2eSession; readonly project: { readonly cwd: string } },
>(
  scenario: {
    readonly name: string;
    run(context: C): Promise<void>;
  },
  mark: (stage: RunningStage) => void,
) {
  return async (context: C) => {
    await scenario.run(context);
    if (scenario.name === "permission" || scenario.name === "approval") {
      mark("decision smoke: cancelled write check");
      const file = join(context.project.cwd, "survey.txt");
      assert.equal(
        lstatSync(file, { throwIfNoEntry: false }),
        undefined,
        "cancelled write created survey.txt",
      );
      mark("survey");
      return;
    }
    if (scenario.name !== "model-and-effort") return;
    mark("decision smoke: picker readiness");
    const { session } = context;
    await session.waitForStatus((status) => status === "ready", 30_000);
    mark("decision smoke: list alternative model");
    const models = await session.listModels();
    const target = models.find((row) => row.id && row.id !== "default" && !row.isCurrent);
    assert.ok(target?.id, "picker offered no different model");
    mark("decision smoke: apply model selection");
    await session.setModel(target.id);
    mark("decision smoke: confirm current model");
    assert.equal((await session.listModels()).find((row) => row.isCurrent)?.id, target.id);
    mark("survey");
  };
}

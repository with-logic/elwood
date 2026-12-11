/** Live assertions for a canary worker's supplied session and project (PRD §12, C-E2E-57). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The worker calls these assertions inside its Node test.
import assert from "node:assert/strict";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { CanaryCheckFailure, type RunningStage } from "../../../scripts/canary/stages.ts";
import type { ElwoodAgentKind } from "../../../src/core/activity/index.ts";
import { type E2eSession, eventSource } from "../session-events.ts";
import { matchesRejectedPromptEcho } from "../survey/rejected-prompt.ts";
import { until } from "../survey/waits.ts";

const titleSpinner: Record<ElwoodAgentKind, RegExp> = {
  claude: /^[⠀-⣿◐◑]\s/u,
  codex: /^[⠀-⣿]\s/u,
};

/** Preserve one real OSC probe in the existing tool-call case (C-TURN-05). */
async function checkWorkingTitle(
  agent: ElwoodAgentKind,
  session: E2eSession,
  toolCall: () => Promise<void>,
) {
  const spinner = titleSpinner[agent];
  await session.waitForStatus((status) => status === "ready", 60_000);
  let sawWorking = false;
  const off = eventSource(session).on("terminal:data", () => {
    if (session.status === "running" && spinner.test(session.terminal.title)) sawWorking = true;
  });
  try {
    await toolCall();
    if (!sawWorking) throw new CanaryCheckFailure("decision smoke: no working OSC window title");
    if (!(await until(() => !spinner.test(session.terminal.title), 15_000)))
      throw new CanaryCheckFailure("decision smoke: OSC window title still shows work at idle");
  } finally {
    off();
  }
}

/** Check outcomes that need the survey session or its scratch project before cleanup (§12). */
export function withLiveSmoke<
  C extends { readonly session: E2eSession; readonly project: { readonly cwd: string } },
>(
  agent: "claude" | "codex",
  scenario: {
    readonly name: string;
    run(context: C): Promise<void>;
  },
  mark: (stage: RunningStage) => void,
  workspaceTrusted: (context: C) => boolean,
  checkComposer: (context: C) => Promise<void>,
  verifyModelCase: (context: C, mark: (stage: RunningStage) => void) => Promise<void> = (
    context,
    mark,
  ) => verifyModelPicker(context.session, mark),
) {
  return async (context: C) => {
    if (scenario.name === "tool-call")
      return checkWorkingTitle(agent, context.session, () => scenario.run(context));
    if (scenario.name === "rejected-turn") {
      let submits = 0;
      let matched = false;
      let stopped = false;
      let rejected = false;
      const source = eventSource(context.session);
      const offHook = source.on("hook", (event) => {
        if (event.hook_event_name === "UserPromptSubmit") {
          submits++;
          matched = matchesRejectedPromptEcho({
            agent,
            prompt: event.prompt,
            nativeSessionId: event.session_id,
          });
        }
        if (event.hook_event_name === "Stop") stopped = true;
      });
      const offActivity = source.on("activity", (event) => {
        if (event.kind === "turn_failure" && event.label === "model_unavailable") rejected = true;
      });
      try {
        await scenario.run(context);
        if (submits !== 1)
          throw new CanaryCheckFailure(
            "decision smoke: rejected turn expected one UserPromptSubmit",
          );
        if (!matched)
          throw new CanaryCheckFailure("decision smoke: rejected prompt echo unconfirmed");
        if (stopped)
          throw new CanaryCheckFailure("decision smoke: rejected turn unexpectedly fired Stop");
        if (!rejected)
          throw new CanaryCheckFailure(
            "decision smoke: rejected turn missing model_unavailable failure",
          );
      } finally {
        offHook();
        offActivity();
      }
      return;
    }
    await scenario.run(context);
    if (scenario.name === "plain-turn") {
      mark("decision smoke: workspace trust not persisted");
      assert.ok(workspaceTrusted(context), "autotrust did not persist for the scratch workspace");
      await checkComposer(context);
      mark("survey");
      return;
    }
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
    await verifyModelCase(context, mark);
    mark("survey");
  };
}

/** Verify the native picker changes only the current session's model (PRD §12, C-API-24). */
export async function verifyModelPicker<S extends E2eSession>(
  session: S,
  mark: (stage: RunningStage) => void,
  applyModel: (session: S, id: string) => Promise<void> = (session, id) => session.setModel(id),
): Promise<void> {
  mark("decision smoke: picker readiness");
  await session.waitForStatus((status) => status === "ready", 30_000);
  mark("decision smoke: list alternative model");
  const models = await session.listModels();
  const target = models.find((row) => row.id && row.id !== "default" && !row.isCurrent);
  assert.ok(target?.id, "picker offered no different model");
  mark("decision smoke: apply model selection");
  await applyModel(session, target.id);
  mark("decision smoke: confirm current model");
  const after = await session.listModels();
  assert.equal(after.find((row) => row.isCurrent)?.id, target.id);
  assert.deepEqual(
    after.filter((row) => row.isDefault).map((row) => row.id),
    models.filter((row) => row.isDefault).map((row) => row.id),
    "session-only switch preserves the picker default",
  );
}

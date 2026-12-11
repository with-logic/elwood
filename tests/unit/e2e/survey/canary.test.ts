/** Replays the survey and missing-decision regressions against the daily smoke gate (PRD §12). */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { type CanaryCase, canaryCases } from "../../../e2e/canary/cases.ts";
import { verifyDecisions } from "../../../e2e/canary/smoke.ts";
import { claudeScenarios } from "../../../e2e/survey/claude-scenarios.ts";
import { codexScenarios } from "../../../e2e/survey/codex-scenarios.ts";
import type { SurveyEntry } from "../../../e2e/survey/entry.ts";

function fixture(item: CanaryCase): SurveyEntry[] {
  const dir = item.agent === "claude" ? "claude-2.1.341" : "codex-0.175.0";
  const stem = item.agent === "claude" ? `${item.scenario}.code-mode-${item.mode}` : item.scenario;
  const file = resolve(import.meta.dirname, "../../../fixtures", dir, "signals", `${stem}.jsonl`);
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

describe("C-E2E-57 daily compatibility smoke set", () => {
  test("selects every live survey scenario and Claude mode exactly once", () => {
    const expected = [
      ...claudeScenarios.flatMap(({ name }) => [`claude/${name}/off`, `claude/${name}/on`]),
      ...codexScenarios.map(({ name }) => `codex/${name}`),
    ];
    expect(canaryCases.map(({ id }) => id).sort()).toEqual(expected.sort());
  });

  test.each(canaryCases)("$id checks the committed real recording", (item) => {
    const check = () => verifyDecisions(item, fixture(item));
    // Recorded before Elwood recognized Claude's compact question. The tool hook
    // and Enter were seen, but the host never received the public question.
    if (item.scenario === "ask-user-question") expect(check).toThrow("question/raised");
    else expect(check).not.toThrow();
  });

  test.each([
    ["codex/plain-turn", "hook/Stop"],
    ["codex/plain-turn", "log/event_msg/task_started"],
    ["codex/plain-turn", "log/event_msg/task_complete"],
    ["claude/plain-turn/off", "log/assistant"],
    ["codex/startup-trust", "step/trust state after"],
    ["claude/plain-turn/on", "activity/assistant_message"],
    ["codex/interrupted-question", "question/closed"],
    ["claude/permission/on", "status/blocked"],
    ["codex/approval", "hook/PermissionRequest"],
    ["claude/startup-trust/off", "dialog/raised"],
    ["codex/startup-trust", "step/answer trust"],
    ["codex/esc-interrupt", "step/press Escape"],
    ["claude/model-and-effort/on", "step/models used"],
    ["codex/resume", "step/resume"],
  ])("%s cannot pass without %s", (id, omitted) => {
    const item = canaryCases.find((c) => c.id === id);
    expect(item).toBeDefined();
    if (!item) throw new Error("unknown case");
    const incomplete = fixture(item).filter((e) => `${e.source}/${e.name}` !== omitted);
    expect(() => verifyDecisions(item, incomplete)).toThrow();
  });
});

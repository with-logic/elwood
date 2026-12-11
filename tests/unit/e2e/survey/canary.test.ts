/** Replays the survey and missing-decision regressions against the daily smoke gate (PRD §12). */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { isRecord } from "../../../../src/core/predicates.ts";
import { type CanaryCase, canaryCases } from "../../../e2e/canary/cases.ts";
import { withLiveSmoke } from "../../../e2e/canary/live-smoke.ts";
import { verifyDecisions, verifyDefaultTurn } from "../../../e2e/canary/smoke.ts";
import { claudeScenarios } from "../../../e2e/survey/claude-scenarios.ts";
import { codexScenarios } from "../../../e2e/survey/codex-scenarios.ts";
import { isSurveyEntry, type SurveyEntry } from "../../../e2e/survey/entry.ts";

// A fixture run must fail before any accidental CLI-home import reads a developer's login.
vi.mock("../../../e2e/claude-home.ts", () => {
  throw new Error("Offline canary checks imported the live Claude home");
});
vi.mock("../../../e2e/codex-home.ts", () => {
  throw new Error("Offline canary checks imported the live Codex home");
});

function fixture(item: CanaryCase): SurveyEntry[] {
  const dir = item.agent === "claude" ? "claude-2.1.341" : "codex-0.175.0";
  const stem = item.agent === "claude" ? `${item.scenario}.code-mode-${item.mode}` : item.scenario;
  const file = resolve(import.meta.dirname, "../../../fixtures", dir, "signals", `${stem}.jsonl`);
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line, i) => {
      const entry: unknown = JSON.parse(line);
      if (!isSurveyEntry(entry))
        throw new Error(`Invalid survey entry in ${stem} at line ${i + 1}`);
      return entry;
    });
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

  test("C-E2E-34 the plain turn runs in native Default mode after the startup smoke", () => {
    const entries = fixture({ id: "codex/plain-turn", scenario: "plain-turn", agent: "codex" });
    expect(() => verifyDefaultTurn(entries)).not.toThrow();
    const planTurn = entries.map((entry) =>
      entry.source === "log" && entry.name === "event_msg/task_started"
        ? { ...entry, detail: { payload: { collaboration_mode_kind: "plan" } } }
        : entry,
    );
    expect(() => verifyDefaultTurn(planTurn)).toThrow("Codex turn did not start in Default mode");
  });

  test("Claude accepts a blocking request closed by its native answer", () => {
    const item = {
      id: "claude/ask-user-question/on",
      agent: "claude",
      scenario: "ask-user-question",
      mode: "on",
    } as const;
    const entries = fixture(item);
    const answer = entries.findIndex(
      (entry) => entry.source === "step" && entry.name === "answer by keys",
    );
    const step = entries[answer];
    if (!step) throw new Error("Claude recording lacks the native answer");
    const detail = { request: { agent: "claude", delivery: "blocking", id: "id#1" } };
    entries.splice(
      answer,
      1,
      { source: "status", name: "blocked", atMs: step.atMs },
      { source: "question", name: "raised", atMs: step.atMs, detail },
      step,
      { source: "question", name: "closed", atMs: step.atMs, detail },
    );
    expect(() => verifyDecisions(item, entries)).not.toThrow();
  });

  test.each([
    "permission",
    "approval",
  ])("%s checks the cancelled write in the scratch project", async (name) => {
    const cwd = mkdtempSync(join(tmpdir(), "elwood-canary-approval-"));
    try {
      const context = {
        project: { cwd },
        get session(): never {
          throw new Error("no CLI needed");
        },
      };
      const run = withLiveSmoke(
        name === "permission" ? "claude" : "codex",
        { name, run: () => Promise.resolve() },
        () => {},
      );
      await expect(run(context)).resolves.toBeUndefined();
      writeFileSync(join(cwd, "survey.txt"), "hello");
      await expect(run(context)).rejects.toThrow("cancelled write");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  const turnCases = canaryCases.filter(({ scenario }) =>
    ["plain-turn", "resume"].includes(scenario),
  );
  test.each(turnCases)("$id accepts ready before the successful Stop callback", (item) => {
    const entries = fixture(item);
    for (let i = 0; i < entries.length; i++) {
      const stop = entries[i];
      if (stop?.source !== "hook" || stop.name !== "Stop") continue;
      const ready = entries.findIndex(
        (e, j) => j > i && e.source === "status" && e.name === "ready",
      );
      if (ready < 0) throw new Error("fixture lacks a ready after Stop");
      entries.splice(i, 1);
      entries.splice(ready, 0, { ...stop, atMs: entries[ready - 1]?.atMs ?? stop.atMs });
      i = ready;
    }
    expect(() => verifyDecisions(item, entries)).not.toThrow();
  });

  test.each([
    "other request",
    "queued",
    "missing identity",
    "closed early",
  ])("Codex rejects %s as proof that the blocking question closed", (mutation) => {
    const item = canaryCases.find(({ id }) => id === "codex/interrupted-question")!;
    const entries = fixture(item);
    const close = entries.findIndex((e) => e.source === "question" && e.name === "closed");
    const event = entries[close];
    if (!(event && isRecord(event.detail) && isRecord(event.detail["request"])))
      throw new Error("missing fixture question");
    if (mutation === "closed early") {
      const answer = entries.findIndex((e) => e.source === "step" && e.name === "press Escape");
      entries.splice(answer, 0, { ...event, atMs: entries[answer]?.atMs ?? 0 });
    } else {
      const request = { ...event.detail["request"] };
      if (mutation === "other request") request["id"] = "id#999";
      if (mutation === "queued") request["delivery"] = "queued";
      if (mutation === "missing identity") delete request["id"];
      entries[close] = { ...event, detail: { ...event.detail, request } };
    }
    expect(() => verifyDecisions(item, entries)).toThrow();
  });

  test.each(
    canaryCases.filter(({ scenario }) => scenario === "model-and-effort"),
  )("$id rejects an unchanged or incorrect native effort after the model switch", (item) => {
    let switched = false;
    const entries = fixture(item).map((e) => {
      if (e.source === "step" && e.name === "type /model with an argument") switched = true;
      if (!switched || e.source !== "log" || !isRecord(e.detail)) return e;
      if (e.name === "assistant") return { ...e, detail: { ...e.detail, effort: "high" } };
      if (e.name !== "turn_context" || !isRecord(e.detail["payload"])) return e;
      return {
        ...e,
        detail: { ...e.detail, payload: { ...e.detail["payload"], effort: "medium" } },
      };
    });
    expect(() => verifyDecisions(item, entries)).toThrow();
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

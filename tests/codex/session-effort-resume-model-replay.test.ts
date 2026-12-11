/** C-CODEX-21: an effort-only resume selects the model in its saved rollout. */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { startCodex } from "../../src/codex/session/index.ts";
import { resumeCodex } from "../../src/codex/session/resume.ts";
import { isRecord } from "../../src/core/predicates.ts";
import type { CodexSessionApi } from "../../src/index.ts";
import { codexCustomModelFooter175 } from "../fixtures/codex-footer-captures/0.175.ts";
import { plainTurnRecord } from "../helpers/survey-record.ts";
import { paint } from "./effort-footer.ts";
import { installFakes, ptys, resetFakes, rolloutHeader, tempDir } from "./helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

const threadModel = "gpt-elwood-resume-thread-model";
const nativeSessionId = "effort-resume-thread";
const screen = codexCustomModelFooter175.rows.join("\n");
const footer = (level: string) =>
  paint(screen.replace("elwood-footer-model default", `${threadModel} ${level}`));

test("C-CODEX-21 an effort-only resume uses the model from the previous turn’s on-disk context", async () => {
  installFakes({ version: "0.175.0" });
  const cwd = tempDir();
  const stateDir = tempDir();
  const options = {
    cwd,
    stateDir,
    autotrust: true,
    approvalPolicy: "never",
    sandbox: "read-only",
    initialSize: { cols: 180, rows: 30 },
  } as const;
  const rollout = join(cwd, "rollout.jsonl");
  writeFileSync(rollout, rolloutHeader(nativeSessionId));
  const first = await startCodex({ ...options, model: threadModel, reasoningEffort: "medium" });
  let resumed: CodexSessionApi | undefined;
  try {
    const { elwoodSessionId } = first;
    const original = ptys[0]!;
    original.emitData(footer("medium"));
    await first.terminal.settled();
    await original.dispatchHook(
      elwoodSessionId,
      {
        ...plainTurnRecord("codex", "hook", "SessionStart"),
        cwd,
        model: threadModel,
        session_id: nativeSessionId,
        transcript_path: rollout,
      },
      stateDir,
    );
    await first.waitForStatus((status) => status === "ready");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const sent = first.sendMessage("The loopback fixture rejects this test prompt.");
    await vi.advanceTimersByTimeAsync(500);
    await sent;
    const recorded = plainTurnRecord("codex", "log", "turn_context");
    if (!isRecord(recorded["payload"])) throw new Error("Missing recorded turn context");
    const context = {
      timestamp: recorded["timestamp"],
      type: recorded["type"],
      payload: { ...recorded["payload"], model: threadModel, effort: "medium" },
    };
    appendFileSync(rollout, `${JSON.stringify(context)}\n`);
    const locator: unknown = JSON.parse(
      readFileSync(join(stateDir, "sessions", elwoodSessionId, "codex-rollout.json"), "utf8"),
    );
    expect(locator).toEqual({ nativeSessionId, path: rollout });
    expect(
      readFileSync(rollout, "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toContainEqual(context);
    vi.useRealTimers();
    await first.stop();

    resumed = await resumeCodex({ ...options, elwoodSessionId, reasoningEffort: "low" });
    const successor = ptys[1]!;
    const command = successor.options.args.join(" ");
    expect(command).toContain(`resume '${nativeSessionId}'`);
    expect(command).toContain(`-c 'model="${threadModel}"'`);
    expect(command).toContain(`-c 'model_reasoning_effort="low"'`);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    successor.emitData(footer("low"));
    await vi.advanceTimersByTimeAsync(10_500);
    await resumed.terminal.settled();
    expect((await resumed.readScreen()).lines.join("\n")).toMatch(
      /^\s+gpt-elwood-resume-thread-model low · /mu,
    );
    await resumed.waitForStatus((status) => status === "ready");
  } finally {
    vi.useRealTimers();
    await resumed?.teardown();
    await first.teardown();
  }
});

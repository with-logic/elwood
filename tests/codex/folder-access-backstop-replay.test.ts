/** Replay Codex's Folder access answer and decline routes through the backstop (C-E2E-50/51). */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, assert, expect, test, vi } from "vitest";
import { turnEndRecordLimitMs } from "../../src/codex/session/rendered-end.ts";
import { isCodexAgentCommandCenter } from "../../src/codex/workspace-trust/command-center-frame.ts";
import { isRecord } from "../../src/core/predicates.ts";
import { setTrustClearanceHiddenForTests } from "../../src/core/trust/clearance-seam.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { isSurveyEntry } from "../e2e/survey/entry.ts";
import { codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import type { FolderAccessCols } from "../helpers/codex-folder-access.ts";
import { paste, start } from "./backstop-harness.ts";
import { ptys, tempDir } from "./helpers.ts";
import { folderAccess175, physicalPath } from "./launch-trust-frames.ts";
import { watchSettlement } from "./workspace-trust-answer-helpers.ts";

const first = "Reply exactly: ONE. Do not use tools.";
const second = "Reply exactly: TWO. Do not use tools.";
const backstopMs = 15_000;

async function launch(autotrust: boolean, cols?: FolderAccessCols) {
  const cwd = physicalPath(tempDir());
  execFileSync("git", ["init", "-q", cwd]);
  const observed = await start({
    cwd,
    autotrust,
    readinessBackstopMs: backstopMs,
    ...(cols && { initialSize: { cols, rows: 40 } }),
  });
  const prompts: string[] = [];
  observed.session.on("hook", (event) => {
    if (event.hook_event_name === "UserPromptSubmit") prompts.push(event.prompt);
  });
  const queued = observed.session.sendMessage(first);
  const queuedState = watchSettlement(queued);
  const gate = folderAccess175(cols ?? 100, cwd);
  const writesAtBackstop: string[][] = [];
  observed.session.on("warning", ({ code }) => {
    if (code === "initial_ready_backstop") writesAtBackstop.push([...observed.writes()]);
  });
  const firstFrameAt = Date.now();
  await observed.paint(tty(gate));
  return { ...observed, writesAtBackstop, firstFrameAt, gate, queued, queuedState, prompts };
}

const routes = [
  { cols: undefined, via: "Back", capture: "command-center-w100", split: true },
  { cols: 70, via: "Back", capture: "command-center-status-w70", split: false },
  { cols: 40, via: "Back", capture: "command-center-directory-w40", split: false },
  { cols: undefined, via: "Escape", capture: "command-center-esc-w100", split: true },
] as const;

test.each(routes)("C-E2E-51 $via at $capture holds a queued message through two backstops", async ({
  cols,
  via,
  capture,
  split,
}) => {
  const { gate, session, paint, writes, statuses, warnings, prompts, queuedState } = await launch(
    false,
    cols,
  );
  const [request] = await session.listDialogs();
  assert.equal(request?.kind, "trust");
  assert.isDefined(request);
  let answer: Promise<void> | undefined;
  if (via === "Escape") {
    await session.sendKeys("\x1b");
    expect(writes()).toEqual(["\x1b"]);
  } else {
    const back = request.choices.find((c) => c.label.startsWith("Back"));
    assert.isDefined(back);
    answer = session.answerDialog(request.id, back.id, { timeoutMs: backstopMs });
    const answerState = watchSettlement(answer);
    await vi.waitFor(() => expect(writes()).toEqual(["\x1b[B"]));
    await paint(tty(gate.replace("› 1.", "  1.").replace("  2.", "› 2.")));
    await vi.waitFor(() => expect(writes()).toEqual(["\x1b[B", "\r"]));
    expect(answerState.settled).toBe(false);
  }
  const declineKeys = [...writes()];
  await paint(tty(capturedFrame(`codex-0.175.0/trust/${capture}`).trimEnd()));
  if (answer) await expect(answer).resolves.toBeUndefined();
  const center = session.terminal.snapshot();
  if (cols === undefined) expect(center.cols).toBeGreaterThanOrEqual(100);
  else expect(center.cols).toBe(cols);
  expect(center.lines[0]).toMatch(
    cols === 70 ? /^ {2}Agent command center {2}Group: / : /^ {2}Command Center {2}by /,
  );
  expect(center.lines[0]?.includes("│")).toBe(split);
  expect(isCodexAgentCommandCenter(center)).toBe(true);
  await vi.advanceTimersByTimeAsync(2 * backstopMs + 5_000);
  expect(warnings.map(({ code }) => code)).toContain("initial_ready_backstop");
  expect(isCodexAgentCommandCenter(session.terminal.snapshot())).toBe(true);
  expect(writes()).toEqual(declineKeys);
  expect([queuedState.settled, prompts, session.status]).toEqual([false, [], "blocked"]);
  expect(statuses).not.toContain("ready");
});

afterEach(() => {
  setTrustClearanceHiddenForTests(false);
  setConfiguredComposerHiddenForTests(false);
});

test("C-E2E-50 an answered Folder access holds the first queued turn until composer evidence returns", async () => {
  setTrustClearanceHiddenForTests(true);
  setConfiguredComposerHiddenForTests(true);
  const {
    session,
    cwd,
    paint,
    writesAtBackstop,
    firstFrameAt,
    queued,
    queuedState,
    statuses,
    warnings,
    writes,
    prompts,
  } = await launch(true, 70);
  await vi.waitFor(() => expect(writes()).toEqual(["1\r"]));
  const composer = capturedFrame("codex-0.174.0/composer/idle-70").trimEnd();
  await paint(codexTty(composer));
  await vi.advanceTimersByTimeAsync(firstFrameAt + backstopMs - 1 - Date.now());
  expect(queuedState.settled).toBe(false);
  expect(writes()).toEqual(["1\r"]);
  expect(warnings.map(({ code }) => code)).not.toContain("initial_ready_backstop");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writesAtBackstop).toEqual([["1\r"]]);
  expect(queuedState.settled).toBe(false);
  expect(writes()).toEqual(["1\r"]);
  setTrustClearanceHiddenForTests(false);
  setConfiguredComposerHiddenForTests(false);
  await paint(codexTty(composer));
  await vi.advanceTimersByTimeAsync(1_000);
  await queued;
  expect(statuses).toContain("ready");
  expect(warnings.map(({ code }) => code)).toContain("initial_ready_backstop");
  expect(writes()).toEqual(["1\r", paste(first), "\r"]);

  const recording = new URL(
    "../fixtures/codex-0.175.0/signals/rejected-turn.jsonl",
    import.meta.url,
  );
  const records: unknown[] = readFileSync(recording, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  const event = records
    .filter(isSurveyEntry)
    .find((entry) => entry.source === "hook" && entry.name === "UserPromptSubmit");
  const hook = event?.detail;
  if (!isRecord(hook)) throw new Error("Missing the rejected turn’s recorded submit hook");
  const submit = async (prompt: string, turnId: string) => {
    const result = await ptys[0]!.dispatchHook(session.elwoodSessionId, {
      ...hook,
      cwd,
      transcript_path: join(cwd, "rollout.jsonl"),
      prompt,
      turn_id: turnId,
    });
    expect(result.exitCode).toBe(0);
  };
  await submit(first, "turn-1");
  // A rejected native model produces no Stop. This replay writes no rollout record either, so
  // the painted idle composer ends the turn at the limit.
  await paint(codexTty(capturedFrame("codex-0.174.0/composer/working-70").trimEnd()));
  await paint(codexTty(composer));
  await vi.advanceTimersByTimeAsync(turnEndRecordLimitMs);
  expect(session.status).toBe("ready");
  const sent = session.sendMessage(second);
  await vi.advanceTimersByTimeAsync(500);
  expect(writes()).toEqual(["1\r", paste(first), "\r", paste(second), "\r"]);
  await sent;
  await submit(second, "turn-2");
  await vi.advanceTimersByTimeAsync(35_000);
  expect(prompts).toEqual([first, second]);
  expect(writes()).toEqual(["1\r", paste(first), "\r", paste(second), "\r"]);
  expect(warnings.map(({ code }) => code)).not.toContain("backstop_input_unconfirmed");
});

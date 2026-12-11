/** Session-only effort and model changes after a cached Claude turn (PRD §5.3, C-API-24). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { parseClaudeModelPicker } from "../../src/claude/models/parse.ts";
import { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import { isRecord } from "../../src/core/predicates.ts";
import type { ElwoodWarningEvent } from "../../src/core/types.ts";
import { isSurveyEntry } from "../e2e/survey/entry.ts";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { start } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";

const composer = claudeTty(
  capturedFrame("claude-2.1.341/model-picker/after-session-effort").trimEnd(),
);
const frame = (name: string) => capturedFrame(`claude-2.1.345/model-after-turn/${name}`).trimEnd();

test.each([
  "off",
  "on",
] as const)("C-API-24 the cached turn's session-only model switch in Code Mode %s", async (mode) => {
  const { session, paint, writes } = await start(
    {
      model: "sonnet",
      reasoningEffort: "low",
      initialSize: { cols: 100, rows: 40 },
      env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: mode === "off" ? "0" : "1" },
    },
    { version: "2.1.345" },
  );
  const pty = ptys[0]!;
  expect(pty.options.env["CLAUDE_CODE_EXPERIMENTAL_CODE_MODE"]).toBe(mode === "off" ? "0" : "1");
  const screen = () => session.terminal.snapshot().text;
  const current = () =>
    parseClaudeModelPicker(screen()).options.find((option) => option.isCurrent)?.id;

  // The second exchange in each recorded survey used Sonnet with low effort.
  const recording = readFileSync(
    new URL(
      `../fixtures/claude-2.1.341/signals/model-and-effort.code-mode-${mode}.jsonl`,
      import.meta.url,
    ),
    "utf8",
  );
  const turn = recording
    .trimEnd()
    .split("\n")
    .map((line): unknown => JSON.parse(line))
    .filter(isSurveyEntry)
    .filter(
      (row) => row.source === "hook" && (row.name === "UserPromptSubmit" || row.name === "Stop"),
    )
    .slice(-2);
  expect(turn.map((row) => row.name)).toEqual(["UserPromptSubmit", "Stop"]);
  await paint(composer);
  const prompt = "Reply with exactly OK again and nothing else.";
  const sent = session.sendMessage(prompt);
  void sent.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(11_000);
  expect(writes()).toEqual([`\x1b[200~${prompt}\x1b[201~`, "\r"]);
  await sent;
  for (const row of turn) {
    if (!isRecord(row.detail)) throw new Error("Missing native hook");
    const result = await pty.dispatchHook(session.elwoodSessionId, {
      ...row.detail,
      ...(row.name === "UserPromptSubmit" && { prompt }),
      cwd: session.cwd,
      transcript_path: join(session.cwd, "native.jsonl"),
    });
    expect(result.exitCode).toBe(0);
  }
  await paint(composer);
  await vi.advanceTimersByTimeAsync(500);
  expect(session.status).toBe("ready");

  const beforeEffort = writes().length;
  const openPicker = async (name: string) => {
    await session.sendKeys("/model");
    await session.sendKeys("\r");
    await paint(frame(name));
  };
  await openPicker("low");
  expect(screen()).toMatch(/Low effort.*to adjust/);
  expect(current()).toBe("claude-sonnet-5-5");
  await session.sendKeys("\x1b[C");
  await paint(frame("medium"));
  await session.sendKeys("s");
  await paint(composer);
  await openPicker("medium");
  expect(screen()).toMatch(/Medium effort.*to adjust/);
  await session.sendKeys("\x1b");
  await paint(composer);
  expect(writes().slice(beforeEffort)).toEqual([
    "/model",
    "\r",
    "\x1b[C",
    "s",
    "/model",
    "\r",
    "\x1b",
  ]);

  const begin = writes().length;
  const switching = session.setModel("claude-opus-5-5", { timeoutMs: 5_000 });
  void switching.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(800);
  expect(writes().slice(begin)).toEqual(["/model", "\r"]);
  await paint(frame("medium"));
  await vi.advanceTimersByTimeAsync(100);
  await paint(frame("up-to-fable"));
  await vi.advanceTimersByTimeAsync(100);
  await paint(frame("up-to-opus"));
  await vi.advanceTimersByTimeAsync(100);
  expect(writes().slice(begin)).toEqual(["/model", "\r", "\x1b[A", "\x1b[A", "s"]);
  await paint(frame("warning"));
  expect(screen()).toMatch(/^\s*Switch model\?\s*$/m);
  await vi.advanceTimersByTimeAsync(100);
  expect(writes().at(-1)).toBe("\r");
  await paint(composer);
  await vi.advanceTimersByTimeAsync(1_000);
  await switching;
  expect(session.status).toBe("ready");
  const warnings = vi.fn<(event: ElwoodWarningEvent) => void>();
  session.on("warning", warnings);
  await openPicker("reopened-current");
  expect(current()).toBe("claude-opus-5-5");
  if (!(session instanceof ClaudeSessionImpl)) throw new Error("Expected a live Claude session");
  expect(session.submissionLedger.pendingRawStart).toBeUndefined();
  const beforeQueued = writes().length;
  const queued = session.sendMessage("after picker");
  void queued.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(2_100);
  expect(warnings.mock.calls.map(([event]) => event.code)).not.toContain("raw_start_unconfirmed");
  expect(writes()).toHaveLength(beforeQueued);

  await session.sendKeys("\x1b");
  await paint(composer);
  await vi.advanceTimersByTimeAsync(500);
  await queued;
  expect(writes().slice(beforeQueued)).toEqual(["\x1b", "\x1b[200~after picker\x1b[201~", "\r"]);
});

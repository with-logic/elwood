/** Replay configured, wrapped and ruled Codex composers through the public session (§5.3). */
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { isRecord } from "../../src/core/predicates.ts";
import { deadlineClock } from "../../src/core/timers.ts";
import {
  type CodexSessionApi,
  type ElwoodSessionStatus,
  type StartCodexOptions,
  startCodex,
} from "../../src/index.ts";
import {
  codexCustomModelFooter175,
  codexSeparatorWrapFooters175,
} from "../fixtures/codex-footer-captures/0.175.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paint } from "./effort-footer.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

let active: CodexSessionApi | undefined;
afterEach(async () => {
  vi.useRealTimers();
  try {
    await active?.teardown();
  } finally {
    active = undefined;
    vi.restoreAllMocks();
    resetFakes();
  }
});

async function launch(version: string, cols: number, options: Partial<StartCodexOptions> = {}) {
  installFakes({ version });
  vi.spyOn(deadlineClock, "now").mockImplementation(() => Date.now());
  const cwd = tempDir();
  const session = await startCodex({ cwd, initialSize: { cols, rows: 40 }, ...options });
  active = session;
  const pty = ptys[0]!;
  const attention: string[] = [];
  const warnings: string[] = [];
  const statuses: ElwoodSessionStatus[] = [];
  session.on("activity", (event) => {
    if (event.kind === "attention") attention.push(event.label);
  });
  session.on("warning", (event) => warnings.push(event.code));
  session.on("status", (event) => statuses.push(event.status));
  // Start the startup deadline on the same fake clock as the first PTY output.
  vi.useFakeTimers();
  const show = async (screen: string, elapsedMs: number) => {
    pty.emitData(paint(screen.trimEnd()));
    const settled = session.terminal.settled();
    await vi.advanceTimersByTimeAsync(0);
    await settled;
    await vi.advanceTimersByTimeAsync(elapsedMs);
  };
  return { session, pty, cwd, show, attention, warnings, statuses };
}

test("C-E2E-38 the configured non-GPT model appears at readiness without a turn", async () => {
  const capture = codexCustomModelFooter175;
  const model = "elwood-footer-model";
  const { session, pty, show, attention, warnings } = await launch(capture.version, capture.cols, {
    model,
  });
  await show(capture.rows.join("\n"), 10_500);
  const screen = session.terminal.snapshot();
  expect(screen.text).toMatch(/^ {2}elwood-footer-model default · \//m);
  expect([screen.cursorX, screen.cursorY]).toEqual([capture.cursorX, capture.cursorRow]);
  expect(pty.options.args.join(" ")).toContain(model);
  expect(session.status).toBe("ready");
  expect(attention).toEqual([]);
  expect(warnings).not.toContain("initial_ready_backstop");
  expect(pty.writes).toEqual([]);
});

test.each(
  codexSeparatorWrapFooters175,
)("C-E2E-48 $shape reaches ready without the backstop", async (capture) => {
  const model = capture.rows
    .find((row) => row.endsWith(" default"))!
    .trim()
    .split(" ")[0]!;
  const { session, pty, show, warnings } = await launch("0.175.0", capture.cols, { model });
  await show(capture.rows.join("\n"), 10_500);
  const rows = session.terminal.snapshot().lines.map((row) => row.trimEnd());
  const at = rows.findIndex((row) => row.startsWith(`  ${model} `));
  expect(at).toBeGreaterThan(0);
  expect(rows[at]!.length + 2).toBeLessThanOrEqual(capture.cols);
  expect(rows[at + 1]).toMatch(/^ {2}· \//);
  expect(session.status).toBe("ready");
  expect(warnings).not.toContain("initial_ready_backstop");
  expect(pty.writes).toEqual([]);
});

const capture174 = (name: string) => capturedFrame(`codex-0.174.0/composer/${name}-70`);
const recordedHooks = readFileSync(
  new URL("../fixtures/codex-0.175.0/signals/plain-turn.jsonl", import.meta.url),
  "utf8",
)
  .trim()
  .split("\n")
  .map((line): unknown => JSON.parse(line));
function recordedHook(name: "UserPromptSubmit" | "Stop") {
  const row = recordedHooks.find(
    (row) => isRecord(row) && row["source"] === "hook" && row["name"] === name,
  );
  if (!(isRecord(row) && isRecord(row["detail"]))) throw new Error(`Missing recorded ${name}`);
  return row["detail"];
}

test("C-E2E-41 a queued message crosses the ruled composer once and both native and rendered endings are observed", async () => {
  // Use the prompt and answer visible in the 0.174.0 capture. The 0.175.0 survey supplies
  // the hook envelopes with redacted text and path fields restored for this session.
  const prompt = "Reply with just: ok";
  const submitted: string[] = [];
  const stopped: string[] = [];
  const { session, pty, cwd, show, statuses } = await launch("0.174.0", 70, {
    hooks: {
      UserPromptSubmit: (event) => {
        submitted.push(event.prompt);
      },
      Stop: (event) => {
        stopped.push(event.last_assistant_message ?? "");
      },
    },
  });
  const send = session.sendMessage(prompt);
  void send.catch(() => {});
  await show(capture174("boot"), 500);
  expect(pty.writes).toEqual([]);
  await show(capture174("idle"), 10_500);
  await send;
  expect(session.terminal.snapshot().text).toContain("OpenAI Codex (v0.174.0)");
  expect(statuses).toContain("ready");
  const writes = [`\x1b[200~${prompt}\x1b[201~`, "\r"];
  expect(pty.writes).toEqual(writes);
  const fields = { cwd, transcript_path: `${cwd}/rollout.jsonl` };
  await pty.dispatchHook(session.elwoodSessionId, {
    ...recordedHook("UserPromptSubmit"),
    ...fields,
    prompt,
  });
  await show(capture174("working"), 250);
  expect(statuses).toContain("running");
  await show(capture174("streaming"), 250);
  await show(capture174("after-turn"), 1000);
  expect(session.statusDecisions().some(({ evidence }) => evidence === "rendered_turn_ended")).toBe(
    true,
  );
  await pty.dispatchHook(session.elwoodSessionId, {
    ...recordedHook("Stop"),
    ...fields,
    last_assistant_message: "ok",
  });
  await vi.advanceTimersByTimeAsync(1000);
  expect(stopped).toEqual(["ok"]);
  const rows = session.terminal.snapshot().lines;
  const composer = rows.findLastIndex((row) => /^› /.test(row));
  expect(composer).toBeGreaterThan(0);
  expect(rows[composer - 1]?.trimEnd()).toBe("─".repeat(70));
  expect(rows[composer + 1]?.trimEnd()).toBe("─".repeat(70));
  expect(rows.some((row) => row.trim() === "• ok")).toBe(true);
  expect(submitted).toEqual([prompt]);
  expect(pty.writes).toEqual(writes);
  expect(session.status).toBe("ready");
});

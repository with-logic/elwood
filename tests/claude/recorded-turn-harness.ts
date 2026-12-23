/** A Claude turn whose transcript a test writes, for tests of what ends it (C-TURN-02). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { onTestFinished, vi } from "vitest";
import type { ClaudeHookEventName } from "../../src/claude/hooks/names.ts";
import { type StartClaudeOptions, startClaude } from "../../src/index.ts";
import { emptyComposer, workingComposer } from "../fixtures/owned-turn/composer.ts";
import { surveyTurn } from "../helpers/survey-turn.ts";
import { watchEnds } from "../helpers/watch-ends.ts";
import { installFakes, ptys, showComposer, tempDir } from "./helpers.ts";

type Row = Readonly<Record<string, unknown>>;

/** The last such transcript row Claude 2.1.341 wrote in one recorded scenario. */
const lastRow = (scenario: string, type: "user" | "assistant"): Row =>
  surveyTurn(`claude-2.1.341/signals/${scenario}.code-mode-off`)("log", type, -1);
const assistant = (block: Row): Row => ({
  type: "assistant",
  message: { role: "assistant", content: [block] },
});

export const rows = {
  text: assistant({ type: "text", text: "Working on it." }),
  toolCall: assistant({ type: "tool_use", id: "tool-1", name: "Bash", input: {} }),
  thinking: assistant({ type: "thinking", thinking: "Hmm." }),
  prompt: { type: "user", promptId: "p1", message: { role: "user", content: "go" } },
  /** Escape during a tool call, and Escape at a permission prompt, which names no message. */
  interrupt: lastRow("esc-interrupt", "user"),
  unnamedInterrupt: lastRow("permission", "user"),
  toolCutByStop: { type: "user", cutByPersonsStop: true },
  apiError: lastRow("rejected-turn", "assistant"),
} satisfies Readonly<Record<string, Row>>;

/**
 * A submitted turn on a working screen. A narrow session gets its own composer, and no working
 * screen, since Claude drops that text there. The clock is fake before the transcript is read.
 */
export async function recordedTurn(
  options: Omit<StartClaudeOptions, "cwd"> = {},
  narrowComposer?: string,
) {
  installFakes();
  const cwd = tempDir();
  const path = join(cwd, "transcript.jsonl");
  writeFileSync(path, "");
  const session = await startClaude({ ...options, cwd });
  onTestFinished(async () => {
    vi.useRealTimers();
    await session.kill();
  });
  const pty = ptys[0]!;
  const hook = (hook_event_name: ClaudeHookEventName, fields: Row = {}) =>
    pty.dispatchHook(session.elwoodSessionId, {
      hook_event_name,
      session_id: "claude-1",
      cwd,
      transcript_path: path,
      ...fields,
    });
  showComposer();
  await session.terminal.settled();
  vi.useFakeTimers();
  const isReady = hook("InstructionsLoaded", {
    file_path: "/tmp/CLAUDE.md",
    memory_type: "Project",
    load_reason: "session_start",
  });
  await vi.advanceTimersByTimeAsync(1_200); // A narrow session is resized and settles first.
  await isReady;
  const paint = async (frame: string) => {
    pty.emitData(frame);
    await vi.advanceTimersByTimeAsync(20); // Long enough to parse, well under one recheck.
  };
  if (narrowComposer) await paint(narrowComposer);
  const sent = session.sendMessage("go");
  await vi.advanceTimersByTimeAsync(500);
  await sent;
  await hook("UserPromptSubmit", { prompt: "go", prompt_id: "p1" });
  if (!narrowComposer) await paint(workingComposer("claude"));
  const statuses: string[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  return {
    ...watchEnds(session),
    session,
    pty,
    hook,
    paint,
    statuses,
    path,
    append: (...added: readonly Row[]) =>
      appendFileSync(path, added.map((row) => `${JSON.stringify(row)}\n`).join("")),
    stop: () => hook("Stop", { prompt_id: "p1", stop_hook_active: false }),
    finish: () => paint(emptyComposer("claude")),
    /** A second finished frame, which Claude can draw after its idle composer. */
    finishWithBanner: () => paint(`${emptyComposer("claude")}\u001b[1;1H  ⎿  Interrupted`),
    work: () => paint(workingComposer("claude")),
    lastReason: () => session.statusDecisions().at(-1)?.reason,
  };
}

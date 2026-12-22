/** A working Codex composer and draft rendered through the fake PTY (C-API-37/56/76). */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import type { CodexHookEventFor } from "../../src/codex/hooks/index.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { start } from "./backstop-harness.ts";
import { becomeReady, ptys, rolloutHeader } from "./helpers.ts";
import { appendRecord } from "./turn-commit-harness.ts";

const size = { cols: 100, rows: 40 };
export function composer({
  draft,
  working = true,
  marker = "›",
}: {
  draft?: string;
  working?: boolean;
  marker?: "›" | "»";
} = {}) {
  const rows = draft
    ?.split(/\r\n?|\n/)
    .map((row, index) => (index === 0 ? `${marker} ${row}` : row ? `  ${row}` : " ")) ?? [
    `${marker} Ask Codex to do anything`,
  ];
  return nativeFrameOutput({
    text: [
      working ? "◦ Working (2s • esc to interrupt)" : "",
      "",
      ...rows,
      "",
      marker === "»" ? "  GPT-6.2-Sol ultra · /project" : "  GPT-6-Luna low · /project",
      "  ← for agents · ? for shortcuts",
    ].join("\n"),
    title: working ? "⠋ Run shell probe | project" : "project",
    cursorX: draft ? rows.at(-1)!.length : 2,
    cursorY: 1 + rows.length,
    visible: true,
  });
}

const nativeWorking = capturedFrame("codex-0.175.0/composer/working-guidance")
  .trimEnd()
  .split("\n");
const livePromptRow = nativeWorking.findLastIndex((row) => row.startsWith("› "));

/** The captured title and queue shortcut accompany a real working draft (C-API-37/56/76). */
export function capturedComposer({
  draft,
  additionalFooterRow,
  pending,
  wrappedCaret = false,
  queueHint = draft !== undefined,
}: {
  draft?: string;
  additionalFooterRow?: string;
  pending?: string | readonly string[];
  wrappedCaret?: boolean;
  queueHint?: boolean;
} = {}) {
  const rows = nativeWorking.slice(0, -1);
  const items = typeof pending === "string" ? [pending] : (pending ?? []);
  const promptRow = livePromptRow + (items.length ? items.length + 2 : 0);
  if (items.length)
    rows.splice(
      livePromptRow - 1,
      0,
      "• Messages to be submitted after next tool call (press esc to interrupt and send immediately)",
      ...items.map((item) => `  ↳ ${item}`),
      "",
    );
  if (draft !== undefined) rows[promptRow] = `› ${draft}`;
  if (wrappedCaret) rows.splice(promptRow + 1, 0, " ");
  if (additionalFooterRow !== undefined) rows.push(additionalFooterRow);
  rows.push(queueHint ? "  tab to queue message · esc to interrupt" : nativeWorking.at(-1)!);
  return nativeFrameOutput({
    text: rows.join("\n"),
    title: "⠋ Run shell probe | project",
    cursorX: wrappedCaret ? 2 : 2 + (draft?.length ?? 0),
    cursorY: promptRow + Number(wrappedCaret),
    visible: true,
  });
}

export async function startWorkingSession(version = "0.175.0", attachRollout = false) {
  const h = await start({ initialSize: size }, { version });
  const rollout = join(h.cwd, "working-rollout.jsonl");
  if (attachRollout) writeFileSync(rollout, rolloutHeader());
  await becomeReady(
    h.session.elwoodSessionId,
    h.cwd,
    attachRollout ? { transcript_path: rollout } : {},
  );
  const anchor = h.session.sendPrompt("Run shell probe");
  await vi.advanceTimersByTimeAsync(150);
  await anchor;
  if (attachRollout) appendRecord(rollout, "task_started", "anchor-turn");
  await ptys[0]!.dispatchHook(h.session.elwoodSessionId, {
    cwd: h.cwd,
    session_id: "codex-1",
    hook_event_name: "UserPromptSubmit",
    prompt: "Run shell probe",
    turn_id: "anchor-turn",
  } satisfies CodexHookEventFor<"UserPromptSubmit">);
  const written = h.writes().length;
  return { ...h, rollout, writes: () => h.writes().slice(written) };
}

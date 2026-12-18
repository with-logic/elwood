/** Codex 0.175 and 0.178 draw each blank draft line as one space (PRD §5.3, C-API-76). */
import { onTestFinished, vi } from "vitest";
import type { CodexHookEventFor } from "../../src/codex/hooks/index.ts";
import { resumeCodex, startCodex } from "../../src/index.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { observeBackstopSession } from "../helpers/backstop-session.ts";
import { backstopMs, start } from "./backstop-harness.ts";
import { becomeReady, installFakes, ptys, tempDir } from "./helpers.ts";

const initialSize = { cols: 80, rows: 20 };
const rule = "─".repeat(initialSize.cols);
type Marker = "›" | "»";
const footers = {
  "›": "  GPT-6-Astra xhigh · /tmp/project",
  "»": "  GPT-6.2-Sol ultra · /tmp/project",
} satisfies Record<Marker, string>;
const idleRow = (marker: Marker) => `${marker} Ask Codex to do anything`;
export const idle = idleRow("›");

export const quoted = "question\n> quoted text. \n\n\n\nWhat happened?";
export const shown = ["› question", "  > quoted text.", " ", " ", " ", "  What happened?"];

/** The composer rows between Codex's rules, with the cursor after the last row. */
export function frame(rows: readonly string[], below?: string) {
  const last = rows.at(-1);
  if (last === undefined) throw new Error("A draft needs a cursor row.");
  const marker: Marker = rows[0]?.startsWith("»") ? "»" : "›";
  return nativeFrameOutput({
    text: [rule, ...rows, rule, below ?? footers[marker]].join("\n"),
    cursorY: rows.length,
    cursorX: rows[0] === idleRow(marker) ? 2 : Math.max(2, last.length),
    visible: true,
    title: "",
  });
}

export async function startIdle(marker: Marker = "›") {
  const h = await start({ initialSize });
  await h.draw(frame([idleRow(marker)]));
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  return h;
}

export async function stage(
  payload: string,
  method: "sendMessage" | "sendPrompt" = "sendMessage",
  marker: Marker = "›",
) {
  const h = await startIdle(marker);
  const sent = h.session[method](payload);
  void sent.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  return { ...h, sent };
}

/** A resumed session on the fake PTY's second process, ready on an idle composer. */
export async function resumeIdle() {
  installFakes();
  const cwd = tempDir();
  const original = await startCodex({ cwd });
  const ready = { hook_event_name: "SessionStart", session_id: "codex-resume", cwd } as const;
  await ptys[0]!.dispatchHook(original.elwoodSessionId, {
    ...ready,
    source: "startup",
    model: "fixture",
  } satisfies CodexHookEventFor<"SessionStart">);
  await original.stop();
  const session = await resumeCodex({
    cwd,
    elwoodSessionId: original.elwoodSessionId,
    initialSize,
    readinessBackstopMs: backstopMs,
  });
  onTestFinished(() => session.teardown());
  const h = await observeBackstopSession(session, () => ptys[1]!);
  await h.draw(frame([idle]));
  await ptys[1]!.dispatchHook(session.elwoodSessionId, {
    ...ready,
    source: "resume",
    model: "fixture",
  } satisfies CodexHookEventFor<"SessionStart">);
  return { ...h, cwd, session };
}

/** Codex's native submit hook for `prompt`, which lets the next queued prompt write. */
export function acceptPrompt(
  h: { cwd: string; session: { elwoodSessionId: string } },
  prompt: string,
) {
  return ptys.at(-1)!.dispatchHook(h.session.elwoodSessionId, {
    cwd: h.cwd,
    session_id: "codex-1",
    hook_event_name: "UserPromptSubmit",
    prompt,
    turn_id: "blank-line-turn",
  } satisfies CodexHookEventFor<"UserPromptSubmit">);
}

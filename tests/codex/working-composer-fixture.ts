/** A working Codex composer and draft rendered through the fake PTY (C-API-37/56/76). */
import { vi } from "vitest";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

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
  return nativeFrameOutput({
    text: [
      working ? "◦ Working (2s • esc to interrupt)" : "",
      "",
      `${marker} ${draft ?? "Ask Codex to do anything"}`,
      "",
      marker === "»" ? "  GPT-6.2-Sol ultra · /project" : "  GPT-6-Luna low · /project",
      "  ← for agents · ? for shortcuts",
    ].join("\n"),
    title: working ? "⠋ Run shell probe | project" : "project",
    cursorX: draft ? draft.length + 2 : 2,
    cursorY: 2,
    visible: true,
  });
}

export async function startWorkingSession() {
  const h = await start({ initialSize: size }, { version: "0.175.0" });
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  const anchor = h.session.sendPrompt("Run shell probe");
  await vi.advanceTimersByTimeAsync(150);
  await anchor;
  const written = h.writes().length;
  return { ...h, writes: () => h.writes().slice(written) };
}

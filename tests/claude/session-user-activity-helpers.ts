/** Authenticated Claude hook and transcript fixtures for user activity (PRD §5.4). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
import { isRecord } from "../../src/core/predicates.ts";
import { type ElwoodActivityEvent, type StartClaudeOptions, startClaude } from "../../src/index.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { installFakes, ptys, tempDir } from "./helpers.ts";

const nativeClaudeSessionId = "claude-native";

type SurveyUserTextRecord = Readonly<Record<string, unknown>> & { readonly promptId: string };

function isSurveyUserTextRecord(detail: unknown): detail is SurveyUserTextRecord {
  if (
    !isRecord(detail) ||
    detail["type"] !== "user" ||
    detail["isSidechain"] !== false ||
    detail["isMeta"] === true ||
    typeof detail["promptId"] !== "string" ||
    detail["promptId"].length === 0
  )
    return false;
  const message = detail["message"];
  if (!isRecord(message) || message["role"] !== "user") return false;
  const content: unknown = message["content"];
  return (
    (typeof content === "string" && content.trim().length > 0) ||
    (Array.isArray(content) &&
      content.length > 0 &&
      content.every(
        (block: unknown) =>
          isRecord(block) &&
          block["type"] === "text" &&
          typeof block["text"] === "string" &&
          block["text"].trim().length > 0,
      ))
  );
}

export function readClaudeSurveyUserTextRecords(recording: string): SurveyUserTextRecord[] {
  const path = new URL(`../fixtures/claude-2.1.341/signals/${recording}.jsonl`, import.meta.url);
  const records: SurveyUserTextRecord[] = [];
  for (const line of readFileSync(path, "utf8").trim().split("\n")) {
    const row: unknown = JSON.parse(line);
    if (isRecord(row) && row["source"] === "log" && isSurveyUserTextRecord(row["detail"])) {
      records.push(row["detail"]);
    }
  }
  return records;
}

export function user(promptId: string, content: unknown) {
  return { type: "user", uuid: `user-${promptId}`, promptId, message: { content } };
}

export async function startActivitySession(
  options: Pick<StartClaudeOptions, "permissionMode"> = {},
) {
  installFakes();
  const cwd = tempDir();
  const transcript = join(cwd, "transcript.jsonl");
  writeFileSync(transcript, "");
  const session = await startClaude({ cwd, ...options });
  const events: ElwoodActivityEvent[] = [];
  session.on("activity", (event) => events.push(event));
  return {
    session,
    events,
    transcript,
    hook: (fields: Record<string, unknown>) =>
      ptys.at(-1)!.dispatchHook(session.elwoodSessionId, {
        session_id: nativeClaudeSessionId,
        cwd,
        transcript_path: transcript,
        ...fields,
      }),
    append: (...items: unknown[]) =>
      appendFileSync(transcript, `${items.map((item) => JSON.stringify(item)).join("\n")}\n`),
  };
}

export async function startPromptActivitySession(
  options: Pick<StartClaudeOptions, "permissionMode"> = {},
) {
  const { session, hook, events, append } = await startActivitySession(options);
  const pty = ptys.at(-1)!;
  const paint = async () => {
    pty.emitData(emptyComposer("claude"));
    await session.terminal.settled();
  };
  await hook({
    hook_event_name: "InstructionsLoaded",
    file_path: "/tmp/CLAUDE.md",
    memory_type: "Project",
    load_reason: "session_start",
  });
  await paint();
  return {
    session,
    hook,
    pty,
    events,
    paint,
    append,
    messages: () => events.filter((event) => event.kind === "user_message"),
    submit: (prompt: string | undefined, prompt_id?: string) =>
      hook({ hook_event_name: "UserPromptSubmit", prompt, prompt_id }),
  };
}

/** Drive the registered watcher's real read pass without depending on the poll clock. */
export function captureClaudeScan() {
  const observe = vi.spyOn(ClaudeTranscriptWatcher.prototype, "observe");
  return () => {
    const watcher = observe.mock.contexts[0];
    if (!(watcher instanceof ClaudeTranscriptWatcher))
      throw new Error("No registered transcript watcher");
    watcher.scan();
  };
}

/** Authenticated Claude hook and transcript fixtures for user activity (PRD §5.4). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ClaudeHookEventFor, type ElwoodActivityEvent, startClaude } from "../../src/index.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { installFakes, ptys, tempDir } from "./helpers.ts";

const nativeClaudeSessionId = "claude-native";

/** Require both the original text and the native ID in a simulated Claude submit. */
export function promptFields(prompt_id: string, prompt: string) {
  return { prompt_id, prompt } satisfies Pick<ClaudeHookEventFor<"UserPromptSubmit">, "prompt"> & {
    prompt_id: string;
  };
}

export function user(promptId: string, content: unknown) {
  return { type: "user", uuid: `user-${promptId}`, promptId, message: { content } };
}

export async function startActivitySession() {
  installFakes();
  const cwd = tempDir();
  const transcript = join(cwd, "transcript.jsonl");
  writeFileSync(transcript, "");
  const session = await startClaude({ cwd });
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

export async function startPromptActivitySession() {
  const { session, hook, events, append } = await startActivitySession();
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
    paint,
    append,
    messages: () => events.filter((event) => event.kind === "user_message"),
    submit: (prompt: string | undefined, prompt_id?: string) =>
      hook({ hook_event_name: "UserPromptSubmit", prompt, prompt_id }),
  };
}

/** Replay the two-turn native compaction hooks from PRD §12, C-E2E-02/03 and C-API-22. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { isRecord } from "../../src/core/predicates.ts";
import { start as startClaude } from "../claude/backstop-harness.ts";
import { ptys as claudePtys, showComposer as showClaude } from "../claude/helpers.ts";
import { start as startCodex } from "../codex/backstop-harness.ts";
import { ptys as codexPtys, showComposer as showCodex } from "../codex/helpers.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";

const prompts = [
  "Write a 300-word summary of how terminals, PTYs, and shells interact. Do not use tools.",
  "Now write 300 words on terminal escape sequences. Do not use tools.",
];

const cases = [
  { agent: "Claude", mode: "0", file: "claude-2.1.345/compact/code-mode-off" },
  { agent: "Claude", mode: "1", file: "claude-2.1.345/compact/code-mode-on" },
  { agent: "Codex", mode: undefined, file: "codex-0.175.0/compact/hooks" },
] as const;

test.each(cases)("C-API-22 $file delivers compaction hooks after two completed turns", async ({
  agent,
  mode,
  file,
}) => {
  const hookNames: string[] = [];
  const startModels: (string | undefined)[] = [];
  const record = (event: { hook_event_name: string }): undefined => {
    hookNames.push(event.hook_event_name);
  };
  const hooks = {
    Stop: record,
    PreCompact: record,
    PostCompact: record,
    SessionStart: (event: { model?: string; hook_event_name: string }): undefined => {
      startModels.push(event.model);
      record(event);
    },
  };
  const { session, writes } =
    agent === "Claude"
      ? await startClaude(
          {
            model: "haiku",
            env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: mode },
            hooks,
          },
          { version: "2.1.345" },
        )
      : await startCodex({ hooks }, { version: "0.175.0" });
  const pty = (agent === "Claude" ? claudePtys : codexPtys)[0]!;
  if (agent === "Claude") {
    expect(pty.options.args.join(" ")).toContain("--model 'haiku'");
    expect(pty.options.env["CLAUDE_CODE_EXPERIMENTAL_CODE_MODE"]).toBe(mode);
  }

  (agent === "Claude" ? showClaude : showCodex)(pty);
  await vi.advanceTimersByTimeAsync(0);
  const lines = readFileSync(new URL(`../fixtures/${file}.jsonl`, import.meta.url), "utf8")
    .trim()
    .split("\n");
  let compacted: Promise<void> | undefined;
  let done = false;
  let sentPrompts = 0;
  for (const line of lines) {
    const event: unknown = JSON.parse(line);
    if (!isRecord(event)) throw new Error("Invalid native hook capture");
    let submittedPrompt: string | undefined;
    if (event["hook_event_name"] === "UserPromptSubmit") {
      const prompt = prompts[sentPrompts++];
      if (prompt === undefined) throw new Error("Unexpected prompt submission");
      expect(event["prompt"]).toBe(`<text:${prompt.length}>`);
      submittedPrompt = prompt;
      const writeCount = writes().length;
      const sent = session.sendMessage(prompt);
      void sent.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(600);
      expect(writes().slice(writeCount)).toEqual([`\x1b[200~${prompt}\x1b[201~`, "\r"]);
      await sent;
    }
    if (event["hook_event_name"] === "PreCompact") {
      expect(hookNames.filter((name) => name === "Stop")).toHaveLength(2);
      compacted = session.compact().then(() => {
        done = true;
      });
      void compacted.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(300);
      expect(writes().slice(-2)).toEqual(["/compact", "\r"]);
    }
    if (event["hook_event_name"] === "PostCompact") expect(done).toBe(false);
    const reply = await pty.dispatchHook(session.elwoodSessionId, {
      ...event,
      ...(submittedPrompt && { prompt: submittedPrompt }),
      cwd: session.cwd,
      ...(event["transcript_path"] !== undefined && {
        transcript_path: join(session.cwd, "session.jsonl"),
      }),
      ...(event["file_path"] !== undefined && { file_path: join(session.cwd, "CLAUDE.md") }),
    });
    expect(reply.exitCode).toBe(0);
    if (event["hook_event_name"] === "Stop") {
      pty.emitData(emptyComposer(agent === "Claude" ? "claude" : "codex"));
      await vi.advanceTimersByTimeAsync(0);
    }
  }
  expect(compacted).toBeDefined();
  expect(done).toBe(true);
  expect(sentPrompts).toBe(prompts.length);
  await compacted;
  expect(hookNames.filter((name) => name.endsWith("Compact"))).toEqual([
    "PreCompact",
    "PostCompact",
  ]);
  if (agent === "Claude") expect(startModels[0]).toMatch(/haiku/i);
});

/** C-E2E-14. Replay both native turns through lazy public send and the on-disk transcript tail. */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { isRecord } from "../../src/core/predicates.ts";
import { ClaudeSession } from "../../src/index.ts";
import type { CodeMode } from "../e2e/survey/claude-survey.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { surveyTurn } from "../helpers/survey-turn.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

const modes = ["off", "on"] as const satisfies readonly CodeMode[];

test.each(
  modes,
)("C-E2E-14 Claude send reuses its live conversation (Code Mode %s)", async (mode) => {
  const row = surveyTurn(`claude-2.1.341/signals/model-and-effort.code-mode-${mode}`);
  installFakes({ version: "2.1.345" });
  const cwd = tempDir();
  const path = join(cwd, "session.jsonl");
  writeFileSync(path, "", { mode: 0o600 });
  const owner = new ClaudeSession({
    cwd,
    autotrust: true,
    env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: mode === "on" ? "1" : "0" },
  });
  vi.useFakeTimers();
  try {
    expect(owner.session).toBeUndefined();
    for (const [i, [prompt, reply]] of (
      [
        ["My favorite animal is the axolotl. Acknowledge it.", "Understood."],
        ["What was my favorite animal?", "axolotl"],
      ] as const
    ).entries()) {
      const answer = owner.send(prompt);
      void answer.catch(() => undefined);
      await vi.waitFor(() => expect(owner.session).toBeDefined());
      const session = owner.session!;
      const pty = ptys[0]!;
      const hook = async (name: string, extra = {}) => {
        const result = await pty.dispatchHook(session.elwoodSessionId, {
          ...row("hook", name, i),
          cwd,
          transcript_path: path,
          ...extra,
        });
        expect(result.exitCode).toBe(0);
      };
      if (i === 0) await hook("SessionStart");
      pty.emitData(emptyComposer("claude"));
      await vi.waitFor(() =>
        expect(pty.writes.filter((value) => value === "\r")).toHaveLength(i + 1),
      );
      expect(pty.writes.at(-2)).toBe(`\x1b[200~${prompt}\x1b[201~`);
      await hook("UserPromptSubmit", { prompt });
      const assistant = row("log", "assistant", i);
      const message = assistant["message"];
      if (!isRecord(message)) throw new Error("Missing Claude assistant message");
      appendFileSync(
        path,
        `${JSON.stringify({
          ...assistant,
          message: { ...message, content: [{ type: "text", text: reply }] },
        })}\n`,
      );
      await hook("Stop", { last_assistant_message: reply });
      await vi.advanceTimersByTimeAsync(3_000);
      await expect(answer).resolves.toBe(reply);
    }
    expect(ptys).toHaveLength(1);
  } finally {
    vi.useRealTimers();
    await owner.close();
  }
});

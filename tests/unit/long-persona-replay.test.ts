/** The first native turn submits all 18 persona lines (PRD §5.3, C-API-31, C-E2E-02/03). */
import { expect, test, vi } from "vitest";
import { deadlineClock } from "../../src/core/timers.ts";
import { start as startClaude } from "../claude/backstop-harness.ts";
import { ptys as claudePtys } from "../claude/helpers.ts";
import { start as startCodex } from "../codex/backstop-harness.ts";
import { ptys as codexPtys } from "../codex/helpers.ts";
import { longPersona } from "../fixtures/long-persona.ts";
import { claudeComposer, claudeTty, codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { personaHooks } from "../helpers/persona-hooks.ts";
import { startupPasteModes } from "../helpers/startup-paste-mode.ts";

const persona = longPersona(
  "When asked anything in this session, reply exactly: ELWOOD_PERSONA_OK.",
);

const cases = [
  { agent: "claude", mode: "0" },
  { agent: "claude", mode: "1" },
  { agent: "codex", mode: undefined },
] as const;

test.each(cases)("C-API-31 $agent (mode=$mode) accepts the entire first turn before Stop", async ({
  agent,
  mode,
}) => {
  const turns: string[] = [];
  const hooks = {
    UserPromptSubmit: (event: { prompt: string }): undefined => {
      turns.push(event.prompt);
    },
    Stop: (): undefined => {
      turns.push("Stop");
    },
  };
  vi.spyOn(deadlineClock, "now").mockImplementation(() => Date.now());
  const { session, writes, paint } =
    agent === "claude"
      ? await startClaude(
          {
            persona,
            autotrust: true,
            hooks,
            model: "haiku",
            permissionMode: "bypassPermissions",
            initialSize: { cols: 200, rows: 35 },
            env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: mode },
          },
          { version: "2.1.345" },
        )
      : await startCodex(
          { persona, autotrust: true, hooks, sandbox: "read-only", approvalPolicy: "never" },
          { version: "0.175.0" },
        );
  const pty = (agent === "claude" ? claudePtys : codexPtys)[0]!;
  expect(writes()).toEqual([]);
  if (agent === "claude") expect(pty.options.env["CLAUDE_CODE_EXPERIMENTAL_CODE_MODE"]).toBe(mode);
  for (const row of personaHooks(agent, session.cwd)) {
    const name = row["hook_event_name"];
    if (agent === "codex" && name === "SessionStart") {
      const modes = startupPasteModes("codex-0.175.0/signals/plain-turn");
      // First native 189-column composer, recorded before the startup persona submit.
      const footer = capturedFrame("codex-0.175.0/persona/first-composer").trimEnd();
      await paint(modes + codexTty(footer));
    }
    if (agent === "claude" && name === "InstructionsLoaded") await paint(claudeTty(claudeComposer));
    if (name === (agent === "codex" ? "SessionStart" : "UserPromptSubmit")) {
      // Codex fires its first SessionStart lazily. Drive the native composer to its paste
      // before replaying any hook, then require a distinct, delayed submitting Enter.
      if (agent === "codex") await vi.advanceTimersByTimeAsync(501);
      else await vi.advanceTimersByTimeAsync(100);
      expect(writes()).toEqual([`\x1b[200~${persona}\x1b[201~`]);
      await vi.advanceTimersByTimeAsync(500);
      expect(writes()).toEqual([`\x1b[200~${persona}\x1b[201~`, "\r"]);
    }
    if (name === "UserPromptSubmit") {
      if (typeof row["prompt"] !== "string" || !row["prompt"].includes("<persona>"))
        throw new Error("Missing recorded persona");
      row["prompt"] = row["prompt"].replace("<persona>", persona);
    }
    if (row["hook_event_name"] === "Stop")
      expect(turns).toEqual([expect.stringContaining(persona)]);
    const reply = await pty.dispatchHook(session.elwoodSessionId, row);
    expect(reply.exitCode).toBe(0);
  }
  expect(turns).toEqual([expect.stringContaining(persona), "Stop"]);
});

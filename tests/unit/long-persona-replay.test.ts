/** The first native turn submits all 18 persona lines (PRD §5.3, C-API-31, C-E2E-02/03). */
import { expect, test, vi } from "vitest";
import { start as startClaude } from "../claude/backstop-harness.ts";
import { ptys as claudePtys } from "../claude/helpers.ts";
import { start as startCodex } from "../codex/backstop-harness.ts";
import { ptys as codexPtys } from "../codex/helpers.ts";
import { personaHooks } from "../helpers/persona-hooks.ts";

const persona = [
  "You are a terse assistant embedded in a product.",
  ...Array.from({ length: 15 }, (_, i) => `Persona rule ${i + 1}: stay concise and factual.`),
  "When asked anything in this session, reply exactly: ELWOOD_PERSONA_OK.",
  "Do not use tools.",
].join("\n");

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
  const { session, writes } =
    agent === "claude"
      ? await startClaude(
          {
            persona,
            autotrust: true,
            hooks,
            model: "haiku",
            permissionMode: "bypassPermissions",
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
    if (row["hook_event_name"] === "UserPromptSubmit") {
      // The Enter must reach the CLI separately, after the long paste has had time to settle.
      await vi.advanceTimersByTimeAsync(1);
      expect(writes()).toEqual([`\x1b[200~${persona}\x1b[201~`]);
      await vi.advanceTimersByTimeAsync(500);
      expect(writes()).toEqual([`\x1b[200~${persona}\x1b[201~`, "\r"]);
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

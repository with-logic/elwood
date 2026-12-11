/** Verify native user hooks and Claude project instructions in the plain-turn canary (C-E2E-06). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The canary calls these assertions inside its Node test.
import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { RunningStage } from "../../../scripts/canary/stages.ts";
import { shellQuote } from "../../../src/runtime/shell.ts";
import { type E2eSession, eventSource } from "../session-events.ts";
import type { ClaudeScenario } from "../survey/claude-survey.ts";
import type { CodexScenario } from "../survey/codex-survey.ts";
import { until } from "../survey/waits.ts";

const stage = "decision smoke: native configuration fidelity";
const marker = "elwood-user-hook-fired";
const instructions = "Answer directly and do not modify files.\n";
const hookWaitMs = 15_000;

const markerCommand = (cwd: string) => `/usr/bin/touch ${shellQuote(join(cwd, marker))}`;
const settingsPath = (cwd: string) => join(cwd, ".claude", "settings.json");
const instructionsPath = (cwd: string) => join(cwd, "CLAUDE.md");

function claudeSettings(cwd: string): string {
  return JSON.stringify({
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: markerCommand(cwd) }] }] },
  });
}

async function checkAfterTurn({
  session,
  runScenario,
  verifyFidelity,
  mark,
}: {
  session: E2eSession;
  runScenario: () => Promise<void>;
  verifyFidelity: () => Promise<void>;
  mark: (value: RunningStage) => void;
}): Promise<void> {
  let hookErrors = 0;
  const unsubscribe = eventSource(session).on("hookError", () => hookErrors++);
  try {
    await runScenario();
    mark(stage);
    await verifyFidelity();
    assert.equal(hookErrors, 0, "bridge reported a hook error");
    mark("survey");
  } finally {
    unsubscribe();
  }
}

/** In the plain-turn canary, write scratch project settings and CLAUDE.md.
 * Verify the native project hook and the bridge's SessionStart and InstructionsLoaded hooks. */
export function withClaudeFidelity(
  scenario: ClaudeScenario,
  mark: (value: RunningStage) => void,
): ClaudeScenario {
  const instructionPaths = new Set<string>();
  let sessionStarts = 0;
  return {
    ...scenario,
    start: {
      ...scenario.start,
      hooks: {
        ...scenario.start?.hooks,
        SessionStart(event) {
          sessionStarts++;
          return scenario.start?.hooks?.SessionStart?.(event);
        },
        InstructionsLoaded(event) {
          instructionPaths.add(event.file_path);
          return scenario.start?.hooks?.InstructionsLoaded?.(event);
        },
      },
    },
    prepare(project) {
      scenario.prepare?.(project);
      mkdirSync(join(project.cwd, ".claude"), { recursive: true });
      writeFileSync(settingsPath(project.cwd), claudeSettings(project.cwd));
      writeFileSync(instructionsPath(project.cwd), instructions);
    },
    run(context) {
      return checkAfterTurn({
        session: context.session,
        runScenario: () => scenario.run(context),
        verifyFidelity: async () => {
          const { cwd } = context.project;
          const path = realpathSync(instructionsPath(cwd));
          assert.ok(
            await until(() => existsSync(join(cwd, marker)), hookWaitMs),
            "project hook did not run",
          );
          assert.ok(sessionStarts > 0, "bridge SessionStart did not fire");
          assert.ok(
            instructionPaths.has(path),
            "Claude did not report loading project instructions",
          );
          assert.equal(readFileSync(settingsPath(cwd), "utf8"), claudeSettings(cwd));
          assert.equal(readFileSync(path, "utf8"), instructions);
        },
        mark,
      });
    },
  };
}

/** In the plain-turn canary, append a SessionStart hook to the scratch Codex config.
 * Verify that the native hook and bridge Stop run together and the user hook stays in config. */
export function withCodexFidelity(
  scenario: CodexScenario,
  mark: (value: RunningStage) => void,
): CodexScenario {
  let stops = 0;
  return {
    ...scenario,
    start: {
      ...scenario.start,
      hooks: {
        ...scenario.start?.hooks,
        Stop(event) {
          stops++;
          return scenario.start?.hooks?.Stop?.(event);
        },
      },
    },
    prepare(project, sandbox) {
      scenario.prepare?.(project, sandbox);
      appendFileSync(
        sandbox.configPath,
        `\n[[hooks.SessionStart]]\nmatcher = "startup|resume|clear|compact"\nhooks = [{ type = "command", command = ${JSON.stringify(markerCommand(project.cwd))}, timeout = 5 }]\n`,
      );
    },
    run(context) {
      return checkAfterTurn({
        session: context.session,
        runScenario: () => scenario.run(context),
        verifyFidelity: async () => {
          const { cwd } = context.project;
          assert.ok(
            await until(() => existsSync(join(cwd, marker)) && stops > 0, hookWaitMs),
            "user hook or bridge Stop did not fire",
          );
          const config = readFileSync(context.sandbox.configPath, "utf8");
          assert.ok(config.includes(marker), "user hook disappeared from config.toml");
          assert.ok(!config.includes("hook-bridge-"), "bridge hooks appeared in user config.toml");
        },
        mark,
      });
    },
  };
}

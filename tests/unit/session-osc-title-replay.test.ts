/** Recorded working titles enter the public session through a fake PTY (C-TURN-05). */
import { readFileSync } from "node:fs";
import { afterEach, expect, test } from "vitest";
import { startClaude, startCodex } from "../../src/index.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { nativeHooks, prepareAdapter, resetAdapters } from "../fixtures/owned-turn/session.ts";

afterEach(resetAdapters);

function recordedTitle(capture: string): string {
  // The full capture preserves the title and screen. Replay only the title so the
  // rendered footer cannot satisfy the working assertion.
  const url = new URL(`../fixtures/${capture}/working-empty-input.json`, import.meta.url);
  const title: unknown = JSON.parse(readFileSync(url, "utf8")).title;
  if (typeof title !== "string") throw new Error(`Missing OSC title in ${capture}`);
  return title;
}

const cases = [
  { agent: "claude", capture: "claude-2.1.281", idle: "✳ Claude Code", start: startClaude },
  { agent: "codex", capture: "codex-0.156.1", idle: "ELWOOD_CAPTURE", start: startCodex },
] as const;

test.each(cases)("C-TURN-05 $agent exposes the working and idle titles and changes status", async ({
  agent,
  capture,
  idle,
  start,
}) => {
  const { helper, cwd } = prepareAdapter(agent);
  const session = await start({ cwd });
  const pty = helper.ptys[0]!;
  const paint = async (title: string) => {
    pty.emitData(`\x1b]0;${title}\x07`);
    await session.terminal.settled();
    expect(session.terminal.title).toBe(title);
  };
  try {
    pty.emitData(emptyComposer(agent));
    await session.terminal.settled();
    await nativeHooks(agent, session, cwd, pty).ready();
    await session.waitForStatus((status) => status === "ready", 1_000);
    const working = recordedTitle(capture);
    await paint(working);
    expect(session.status).toBe("running");
    expect(session.statusDecisions().at(-1)?.evidence).toBe("rendered_turn_started");
    await paint(idle);
    expect(session.status).toBe("ready");
    expect(session.statusDecisions().at(-1)?.evidence).toBe("rendered_turn_ended");
  } finally {
    await session.kill();
  }
});

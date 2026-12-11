/**
 * Replaces only expensive adapter launches for compiled-process CLI tests (PRD §12A.2–3, C-CLI-23/24/27).
 * Argument parsing, request preparation, turn handling, output, and private state use
 * the built artifact. The ordinary entrypoint still receives the real process argv.
 */
import { rmSync } from "node:fs";
import { defaultCliLaunchDependencies } from "../../../dist/cli/session/launch.js";
import {
  createSessionRecord,
  prepareStateDir,
  readSessionRecord,
  sessionDir,
  updateSessionResumeId,
  writeSessionRecord,
} from "../../../dist/state/store.js";
import { FakeUnderlying } from "../../unit/simple-fakes.ts";
import { replayTrust, replayTurn } from "./session-signals.mjs";

function launch(agent, options, elwoodSessionId, resumed) {
  const { cwd, stateDir } = options;
  if (resumed) {
    const record = readSessionRecord(stateDir, elwoodSessionId);
    if (record.adapter !== agent || record.cwd !== cwd)
      throw new Error("Wrong resume adapter or workspace");
  } else {
    prepareStateDir(stateDir, { cwd });
    const record = createSessionRecord({ cwd, id: elwoodSessionId, adapter: agent });
    const agentResumeId = `native-${elwoodSessionId}`;
    writeSessionRecord(
      updateSessionResumeId(record, agent, agentResumeId),
      sessionDir(stateDir, elwoodSessionId),
    );
  }
  const session = Object.assign(new FakeUnderlying(), { elwoodSessionId, cwd });
  if (agent === "claude" && !options.autotrust) replayTrust(session);
  else replayTurn(session, agent, resumed);
  session.teardown = async () =>
    rmSync(sessionDir(stateDir, elwoodSessionId), { recursive: true, force: true });
  return Promise.resolve(session);
}

Object.assign(defaultCliLaunchDependencies, {
  startClaude: (options, elwoodSessionId) => launch("claude", options, elwoodSessionId, false),
  startCodex: (options, elwoodSessionId) => launch("codex", options, elwoodSessionId, false),
  resumeClaude: (options) => launch("claude", options, options.elwoodSessionId, true),
  resumeCodex: (options) => launch("codex", options, options.elwoodSessionId, true),
});

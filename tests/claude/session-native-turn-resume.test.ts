/** Live native turns hold input after Claude resumes through a verified composer (C-TURN-01). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { resumeClaude, startClaude } from "../../src/index.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { captureClaudeScan, user } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
  resetFakes();
});

test("C-TURN-01 C-API-28 a live transcript prompt after resume holds queued input through its own Stop", async () => {
  installFakes();
  const cwd = tempDir();
  const transcript = join(cwd, "resumed.jsonl");
  writeFileSync(transcript, "");
  const original = await startClaude({ cwd });
  const native = { cwd, session_id: "existing", transcript_path: transcript };
  await ptys[0]!.dispatchHook(original.elwoodSessionId, {
    ...native,
    hook_event_name: "UserPromptSubmit",
    prompt: "previous conversation",
    prompt_id: "prior",
  });
  await original.stop();
  const scan = captureClaudeScan();
  const resumed = await resumeClaude({ cwd, elwoodSessionId: original.elwoodSessionId });
  const pty = ptys[1]!;
  const observe = (fields: Record<string, unknown>) =>
    pty.dispatchHook(resumed.elwoodSessionId, { ...native, ...fields });
  try {
    await observe({ hook_event_name: "SessionStart", source: "resume" });
    pty.emitData(emptyComposer("claude"));
    await resumed.terminal.settled();
    expect(resumed.status).toBe("ready");
    appendFileSync(transcript, `${JSON.stringify(user("autonomous", []))}\n`);
    scan();
    expect(resumed.statusDecisions().at(-1)).toMatchObject({
      evidence: "transcript_turn_started",
      to: "running",
    });
    const queued = resumed.sendMessage("after resumed turn");
    void queued.catch(() => {});
    await observe({ hook_event_name: "Stop", prompt_id: "older" });
    expect(pty.writes).toEqual([]);
    const start = resumed.statusDecisions().length;
    await observe({ hook_event_name: "Stop", prompt_id: "autonomous" });
    await queued;
    expect(
      resumed
        .statusDecisions()
        .slice(start)
        .filter((d) => d.to === "ready"),
    ).toHaveLength(1);
    expect(pty.writes).toEqual(["\x1b[200~after resumed turn\x1b[201~", "\r"]);
  } finally {
    await resumed.kill();
  }
});

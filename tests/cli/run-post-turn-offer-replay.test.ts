/** Replay the native Stop and late auto-mode offer through the JSONL run command (C-CLI-05). */
import { randomUUID } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { executeRun } from "../../src/cli/run/index.ts";
import { HeadlessCliSession } from "../../src/cli/session/index.ts";
import { createCliLaunch, defaultCliLaunchDependencies } from "../../src/cli/session/launch.ts";
import { AsyncOutputSink } from "../../src/cli/stream.ts";
import { isRecord } from "../../src/core/predicates.ts";
import { installFakes, ptys, resetFakes, tempDir } from "../claude/helpers.ts";
import { idleScreen, offerOnScreen, offerScreen, workingText } from "../fixtures/offer-frames.ts";
import { nativeHooks } from "../fixtures/owned-turn/session.ts";
import { advanceUntil } from "../helpers/advance-until.ts";
import { effectiveRequest } from "./main-fakes.ts";
import { FakeSignals, MemoryWriter } from "./run-fakes.ts";

afterEach(resetFakes);

test("C-CLI-05 a JSONL run succeeds after the completed prompt paints the captured Claude offer", async () => {
  installFakes();
  const cwd = tempDir();
  const transcript = join(cwd, "transcript.jsonl");
  writeFileSync(transcript, "");
  const request = effectiveRequest({
    agent: "claude",
    permissionMode: "auto",
    initialSize: { cols: 140, rows: 40 },
    output: "jsonl",
    prompt: "Reply with exactly OK.",
    cwd,
    stateDir: join(cwd, ".elwood"),
  });
  const elwoodSessionId = randomUUID();
  const facade = new HeadlessCliSession(
    request,
    elwoodSessionId,
    createCliLaunch(request, elwoodSessionId, defaultCliLaunchDependencies),
  );
  const live = await facade.start();
  const pty = ptys[0]!;
  const hooks = nativeHooks("claude", live, cwd, pty);
  const stdout = new MemoryWriter();
  const stderr = new MemoryWriter();
  try {
    vi.useFakeTimers();
    await hooks.hook({
      hook_event_name: "SessionStart",
      source: "startup",
      transcript_path: transcript,
    });
    await hooks.hook({
      hook_event_name: "InstructionsLoaded",
      file_path: "/tmp/CLAUDE.md",
      memory_type: "Project",
      load_reason: "session_start",
    });
    pty.emitData(idleScreen);
    await live.waitForStatus((status) => status === "ready", 1_000);
    await vi.advanceTimersByTimeAsync(25);
    const run = executeRun(
      request,
      facade,
      { stdout: new AsyncOutputSink(stdout), stderr: new AsyncOutputSink(stderr) },
      { signals: new FakeSignals() },
    );
    void run.catch(() => undefined);
    await advanceUntil(() => pty.writes.includes("\r"));
    expect(pty.writes).toEqual([`\u001b[200~${request.prompt}\u001b[201~`, "\r"]);
    pty.emitData(offerScreen(workingText));
    await hooks.submit("turn-1", request.prompt);
    await hooks.stop("turn-1", "OK");
    await vi.advanceTimersByTimeAsync(70);
    pty.emitData(offerOnScreen);
    await advanceUntil(() => live.status === "blocked");
    // The transcript tail can arrive after Stop and the offer's paint.
    appendFileSync(
      transcript,
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "OK" }] } }) +
        "\n",
    );
    await advanceUntil(() => stdout.value.includes('"type":"result"'), { timeoutMs: 5_000 });
    expect(await run).toBe(0);
    const records: unknown[] = stdout.value
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const statuses = records
      .filter(isRecord)
      .filter((row) => row["type"] === "status")
      .map((row) => row["status"]);
    const running = statuses.indexOf("running");
    const ready = statuses.indexOf("ready", running + 1);
    expect(running).toBeGreaterThanOrEqual(0);
    expect(ready).toBeGreaterThan(running);
    expect(statuses.indexOf("blocked", ready + 1)).toBeGreaterThan(ready);
    expect(records.at(-1)).toMatchObject({ type: "result", agent: "claude", response: "OK" });
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});

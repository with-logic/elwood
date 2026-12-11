/** Start and resume with a queued submission behind Codex's native update offer (C-E2E-26/27). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The resume test first proves its seed conversation through the public session API.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { firstKeyDelayMs } from "../../src/codex/update-prompt.ts";
import { pasteSettleDelayMs } from "../../src/core/input/index.ts";
import {
  type CodexSessionApi,
  resumeCodex,
  type StartCodexOptions,
  startCodex,
} from "../../src/index.ts";
import { codexTty, tty } from "../fixtures/trust-composer.ts";
import { firstMessage, pasted, recordedHooks } from "../helpers/backstop-release-replay.ts";
import { replayTurnHooks } from "../helpers/backstop-turn-replay.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import type { FakePty } from "../helpers/fake-pty.ts";
import { paintSettled } from "../helpers/paint-settled.ts";
import { startupPasteModes } from "../helpers/startup-paste-mode.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { appendRecord } from "./turn-commit-harness.ts";

afterEach(resetFakes);

const cases = [
  // 0.171.0 drew the same npm offer at start and resume. Its post-skip capture is from resume.
  {
    id: "C-E2E-27",
    launch: "start",
    version: "0.171.0",
    offer: "offer-npm",
    boot: "resume-placeholder",
    configured: "resume-skipped-composer",
  },
  {
    id: "C-E2E-26",
    launch: "resume",
    version: "0.171.0",
    offer: "offer-npm",
    boot: "resume-placeholder",
    configured: "resume-skipped-composer",
  },
  // The 0.174.0 standalone capture contains a complete fresh-start sequence, including its boot repaint.
  {
    id: "C-E2E-27",
    launch: "start",
    version: "0.174.0",
    offer: "offer-100x30",
    boot: "start-boot-composer",
    configured: "start-skipped-composer",
  },
] as const;

// The plain-turn survey writes task_started before its hooks and task_complete immediately after Stop.
async function answeredTurn(session: CodexSessionApi, pty: FakePty, prompt: string, turn: number) {
  const transcript = join(session.cwd, "transcript.jsonl");
  if (turn === 1) {
    const header = { type: "session_meta", payload: { id: "native-replay" } };
    writeFileSync(transcript, `${JSON.stringify(header)}\n`);
  }
  appendRecord(transcript, "task_started", `turn-${turn}`);
  await replayTurnHooks("codex", session, pty, prompt, turn);
  appendRecord(transcript, "task_complete", `turn-${turn}`);
  await vi.advanceTimersByTimeAsync(1_000);
}

async function seedResumableSessionId(options: StartCodexOptions) {
  const first = await startCodex({ ...options, hooks: {} });
  const pty = ptys.at(-1)!;
  const started: string[] = [];
  first.on("hook", (event) => {
    if (event.hook_event_name === "SessionStart") started.push(event.session_id);
  });
  vi.useFakeTimers();
  try {
    const idle = capturedFrame("codex-0.164.0/boot/configured-composer").trimEnd();
    const modes = startupPasteModes("codex-0.175.0/signals/plain-turn");
    await paintSettled(pty, first, modes + codexTty(idle));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(first.status).toBe("ready");
    const seed = "Reply exactly: OK. Do not use tools.";
    const submitted = first.sendMessage(seed);
    void submitted.catch(() => {});
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pty.writes).toEqual(pasted(seed));
    await submitted;
    await answeredTurn(first, pty, seed, 1);
    expect(started).toHaveLength(1);
    expect(first.status).toBe("ready");
    return first.elwoodSessionId;
  } finally {
    vi.useRealTimers();
    await first.stop();
  }
}

describe.each(cases)("$id Codex $version $launch", ({
  launch,
  version,
  offer,
  boot,
  configured,
}) => {
  test.each([
    0, 2_000,
  ])("only the plain Skip reaches the offer while the repaint is delayed %i ms", async (lag) => {
    installFakes({ version });
    const opts = {
      cwd: tempDir(),
      initialSize: { cols: 100, rows: 30 },
      sandbox: "read-only",
      approvalPolicy: "never",
      autotrust: true,
    } as const;
    const capture = (name: string) => capturedFrame(`codex-${version}/update/${name}`).trimEnd();
    const turns = recordedHooks();
    const session: CodexSessionApi =
      launch === "start"
        ? await startCodex({ ...opts, hooks: turns.hooks })
        : await resumeCodex({
            ...opts,
            elwoodSessionId: await seedResumableSessionId(opts),
            hooks: turns.hooks,
          });
    const pty = ptys.at(-1)!;
    const activity: { kind: string; label: string }[] = [];
    const warnings: string[] = [];
    session.on("activity", ({ kind, label }) => activity.push({ kind, label }));
    session.on("warning", ({ code }) => warnings.push(code));
    vi.useFakeTimers();
    try {
      const queued =
        launch === "start" ? session.sendPrompt(firstMessage) : session.sendMessage(firstMessage);
      void queued.catch(() => {});
      // The npm capture includes a resume-only status row. A fresh launch has the same boot composer.
      const bootFrame =
        launch === "start" ? capture(boot).replace("  Resuming session…", "") : capture(boot);
      await paintSettled(pty, session, codexTty(bootFrame));
      await vi.advanceTimersByTimeAsync(launch === "resume" ? 100 : 1_000);
      expect(pty.writes).toEqual([]);
      await paintSettled(pty, session, `${tty(capture(offer))}\x1b[?25l`);
      await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
      expect(pty.writes).toEqual(["2"]);
      // Codex took the digit immediately. Elwood still sees the offer until the delayed read.
      await vi.advanceTimersByTimeAsync(lag);
      expect(pty.writes).toEqual(["2"]);
      await paintSettled(pty, session, codexTty(bootFrame));
      await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
      expect(pty.writes).toEqual(["2"]);
      await paintSettled(pty, session, codexTty(capture(configured)));
      await vi.advanceTimersByTimeAsync(1_000);
      const delivered = ["2", ...pasted(firstMessage)];
      expect(pty.writes).toEqual(delivered);
      await queued;
      await answeredTurn(session, pty, firstMessage, launch === "start" ? 1 : 2);
      expect(turns.prompts).toEqual([firstMessage]);
      expect(turns.stops).toEqual(["Stop"]);
      expect(session.status).toBe("ready");
      expect(pty.writes).toEqual(delivered);
      expect(activity.filter((e) => e.kind === "startup_prompt")).toEqual([
        { kind: "startup_prompt", label: "update" },
      ]);
      expect(activity.map((e) => e.label)).not.toContain("codex-unidentified-dialog");
      expect(warnings).toEqual([]);
    } finally {
      vi.useRealTimers();
      await session.stop();
    }
  });
});

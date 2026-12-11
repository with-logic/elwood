/** C-CODEX-21: launch arguments, configured composer and a public high-effort turn. */
import { afterEach, expect, test, vi } from "vitest";
import { startCodex } from "../../src/index.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { effortSignal } from "../helpers/effort-replay.ts";
import { effortLow, initialSize, paint } from "./effort-footer.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test.each([
  "ultra",
  "high",
] as const)("C-CODEX-21 launches with %s effort and observes the configured composer", async (effort) => {
  installFakes({ version: effort === "ultra" ? "0.169.0" : "0.175.0" });
  const cwd = tempDir();
  const session = await startCodex({
    cwd,
    initialSize,
    sandbox: "read-only",
    approvalPolicy: "never",
    autotrust: true,
    reasoningEffort: effort,
    ...(effort === "ultra" ? { model: "gpt-6.2-sol" } : {}),
  });
  try {
    const pty = ptys[0]!;
    const command = pty.options.args.join(" ");
    expect(command).toContain(`-c 'model_reasoning_effort="${effort}"'`);
    const screen =
      effort === "ultra"
        ? capturedFrame("codex-0.169.0/ultra-composer")
        : effortLow.replace("GPT-6-Luna low", "GPT-6-Luna high");
    pty.emitData(paint(screen));
    await session.terminal.settled();
    const envelope = { cwd, session_id: "effort-turn", transcript_path: undefined };
    await pty.dispatchHook(session.elwoodSessionId, {
      ...effortSignal("codex", "hook", "SessionStart"),
      ...envelope,
    });
    await session.waitForStatus((state) => state === "ready");
    if (effort === "ultra") {
      expect(command).toContain("--model 'gpt-6.2-sol'");
      expect(session.terminal.snapshot().text).toContain("GPT-6.2-Sol ultra");
      expect(pty.writes).toEqual([]);
      return;
    }
    const statuses: string[] = [];
    session.on("status", ({ status }) => statuses.push(status));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const sent = session.sendMessage("Reply exactly: OK. Do not use tools.");
    await vi.advanceTimersByTimeAsync(500);
    await sent;
    expect(session.status).toBe("running");
    expect(pty.writes).toEqual(["\x1b[200~Reply exactly: OK. Do not use tools.\x1b[201~", "\r"]);
    await pty.dispatchHook(session.elwoodSessionId, {
      ...effortSignal("codex", "hook", "UserPromptSubmit"),
      ...envelope,
      prompt: "Reply exactly: OK. Do not use tools.",
    });
    await pty.dispatchHook(session.elwoodSessionId, {
      ...effortSignal("codex", "hook", "Stop"),
      ...envelope,
    });
    expect(statuses).toEqual(["running", "ready"]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

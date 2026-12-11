/** C-CODEX-21: launch arguments, configured composer and a public high-effort turn. */
import { afterEach, expect, test, vi } from "vitest";
import { type CodexSessionApi, type ElwoodSessionStatus, startCodex } from "../../src/index.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { plainTurnRecord } from "../helpers/survey-record.ts";
import { effortLow, initialSize, paint } from "./effort-footer.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

let active: CodexSessionApi | undefined;
afterEach(async () => {
  vi.useRealTimers();
  try {
    await active?.teardown();
  } finally {
    active = undefined;
    resetFakes();
  }
});

async function configuredSession(
  version: string,
  screen: string,
  options: { reasoningEffort: "high" | "ultra"; model?: string },
) {
  installFakes({ version });
  const cwd = tempDir();
  const session = await startCodex({
    cwd,
    initialSize,
    sandbox: "read-only",
    approvalPolicy: "never",
    autotrust: true,
    ...options,
  });
  active = session;
  const pty = ptys[0]!;
  pty.emitData(paint(screen));
  await session.terminal.settled();
  const envelope = { cwd, session_id: "effort-turn", transcript_path: undefined };
  await pty.dispatchHook(session.elwoodSessionId, {
    ...plainTurnRecord("codex", "hook", "SessionStart"),
    ...envelope,
  });
  await session.waitForStatus((state) => state === "ready");
  return { session, pty, envelope };
}

test("C-CODEX-21 an ultra-effort launch reaches its configured composer without a turn", async () => {
  const { session, pty } = await configuredSession(
    "0.169.0",
    capturedFrame("codex-0.169.0/ultra-composer"),
    {
      model: "gpt-6.2-sol",
      reasoningEffort: "ultra",
    },
  );
  const command = pty.options.args.join(" ");
  expect(command).toContain(`-c 'model_reasoning_effort="ultra"'`);
  expect(command).toContain("--model 'gpt-6.2-sol'");
  expect(session.terminal.snapshot().text).toContain("GPT-6.2-Sol ultra");
  expect(pty.writes).toEqual([]);
});

test("C-CODEX-21 a high-effort launch sends a turn and returns to ready after Stop", async () => {
  const { session, pty, envelope } = await configuredSession(
    "0.175.0",
    effortLow.replace("GPT-6-Luna low", "GPT-6-Luna high"),
    { reasoningEffort: "high" },
  );
  expect(pty.options.args.join(" ")).toContain(`-c 'model_reasoning_effort="high"'`);
  const statuses: ElwoodSessionStatus[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const prompt = "Reply exactly: OK. Do not use tools.";
  const sent = session.sendMessage(prompt);
  await vi.advanceTimersByTimeAsync(500);
  await sent;
  expect(session.status).toBe("running");
  expect(pty.writes).toEqual([`\x1b[200~${prompt}\x1b[201~`, "\r"]);
  await pty.dispatchHook(session.elwoodSessionId, {
    ...plainTurnRecord("codex", "hook", "UserPromptSubmit"),
    ...envelope,
    prompt,
  });
  await pty.dispatchHook(session.elwoodSessionId, {
    ...plainTurnRecord("codex", "hook", "Stop"),
    ...envelope,
  });
  expect(statuses).toEqual(["running", "ready"] satisfies ElwoodSessionStatus[]);
});

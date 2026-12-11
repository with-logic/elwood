/** Observe the real Codex configuration before exercising Plan mode (PRD §5.3, C-E2E-34). */
import { CanaryCheckFailure, type RunningStage } from "../../../scripts/canary/stages.ts";
import { startDelayingProxy } from "../delaying-proxy.ts";
import type { CodexScenario, CodexScenarioContext } from "../survey/codex-survey.ts";
import { settle, until } from "../survey/waits.ts";

const connectionHoldMs = 12_000;
const startupTimeoutMs = 70_000;
const requestedEffort = "low";
const model = "gpt-6-luna";
const footerEffort = new RegExp(
  `^ {2}${RegExp.escape(model)} (default|${requestedEffort})\\b`,
  "im",
);
const commandTimeoutMs = 10_000;

/** Use the native footer, independently of Elwood's own readiness matcher. */
function effortLabel({ terminal }: CodexScenarioContext["session"]) {
  return footerEffort.exec(terminal.snapshot().text)?.[1]?.toLowerCase();
}

async function verifyPlanMode(
  { session, recording }: CodexScenarioContext,
  mark: (stage: RunningStage) => void,
) {
  mark("decision smoke: enter Codex Plan mode");
  await session.waitForStatus((status) => status === "ready", 30_000);
  recording.step("enter /plan");
  const screen = () => session.terminal.snapshot().text;
  await session.sendKeys("/plan");
  if (!(await until(() => /^ {0,2}›\s*\/plan\s*$/m.test(screen()), commandTimeoutMs)))
    throw new CanaryCheckFailure("decision smoke: enter Codex Plan mode");
  await session.sendKeys("\r");
  const badge = /(?:^| {2,})Plan mode(?: \([^\n)]*\))?(?: {2,}| ·|$)/m;
  if (!(await until(() => badge.test(screen()), commandTimeoutMs)))
    throw new CanaryCheckFailure("decision smoke: enter Codex Plan mode");
  // Outlast the connection delay so a late native configuration can still reset the mode.
  await settle(connectionHoldMs + 1_000);
  if (!badge.test(screen())) throw new CanaryCheckFailure("decision smoke: enter Codex Plan mode");

  mark("decision smoke: restore Codex Default mode");
  recording.step("leave Plan mode");
  await session.sendKeys("\u001b[Z");
  if (
    !(await until(
      () => !badge.test(screen()) && effortLabel(session) !== undefined,
      commandTimeoutMs,
    ))
  )
    throw new CanaryCheckFailure("decision smoke: restore Codex Default mode");
  mark("survey");
}

export async function withConfiguredStartup<T>(
  scenario: CodexScenario,
  mark: (stage: RunningStage) => void,
  run: (scenario: CodexScenario) => Promise<T>,
): Promise<T> {
  const proxy = await startDelayingProxy(connectionHoldMs);
  try {
    return await run({
      ...scenario,
      start: {
        ...scenario.start,
        model,
        reasoningEffort: requestedEffort,
        configOverrides: [
          ...(scenario.start?.configOverrides ?? []),
          'tui.status_line=["model-with-reasoning"]',
        ],
        env: proxy.env,
      },
      async run(context) {
        mark("decision smoke: configured Codex startup");
        const { session, recording } = context;
        let sawDefault = false;
        let ready = false;
        let configured = false;
        let proxied = false;
        const captureReady = () => {
          if (session.status !== "ready" || ready) return;
          configured = effortLabel(session) === requestedEffort;
          proxied = proxy.openedTunnelCount() > 0;
          ready = true;
        };
        const unsubscribe = session.on("status", captureReady);
        captureReady();
        try {
          const observed = await until(() => {
            if (!ready && effortLabel(session) === "default") sawDefault = true;
            return ready;
          }, startupTimeoutMs);
          if (!(observed && sawDefault && configured && proxied))
            throw new CanaryCheckFailure("decision smoke: configured Codex startup");
        } finally {
          unsubscribe();
        }
        recording.step("configured Codex startup", { sawDefault });
        await verifyPlanMode(context, mark);
        await scenario.run(context);
      },
    });
  } finally {
    await proxy.close();
  }
}

/** Observe the real Codex configuration before exercising Plan mode (PRD §5.3, C-E2E-34). */
import { CanaryCheckFailure, type RunningStage } from "../../../scripts/canary/stages.ts";
import { startDelayingProxy } from "../delaying-proxy.ts";
import type { CodexScenario, CodexScenarioContext } from "../survey/codex-survey.ts";
import { until } from "../survey/waits.ts";

const connectionHoldMs = 12_000;
const startupTimeoutMs = 70_000;
const requestedEffort = "low";
const model = "gpt-6-luna";

/** Use the native footer, independently of Elwood's own readiness matcher. */
function effortLabel({ terminal }: CodexScenarioContext["session"]) {
  return terminal
    .snapshot()
    .text.match(/^ {2}gpt-6-luna (default|low)\b/im)?.[1]
    ?.toLowerCase();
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
        const unsubscribe = session.on("status", ({ status }) => {
          if (status !== "ready" || ready) return;
          configured = effortLabel(session) === requestedEffort;
          proxied = proxy.openedTunnelCount() > 0;
          ready = true;
        });
        try {
          const observed = await until(() => {
            if (!ready && effortLabel(session) === "default") sawDefault = true;
            return ready;
          }, startupTimeoutMs);
          if (!(observed && configured && proxied))
            throw new CanaryCheckFailure("decision smoke: configured Codex startup");
        } finally {
          unsubscribe();
        }
        recording.step("configured Codex startup", { sawDefault });
        mark("survey");
        await scenario.run(context);
      },
    });
  } finally {
    await proxy.close();
  }
}

/** Exercise the pinned CLI's real updater before driving the idle-escape survey (C-CODEX-12). */
import { CanaryCheckFailure, type RunningStage } from "../../../scripts/canary/stages.ts";
import { readCodexDismissedVersion } from "../codex-update-check.ts";
import { type CodexUpdateOffer, codexUpdateOffer } from "../codex-update-offer/index.ts";
import type { CodexScenario } from "../survey/codex-survey.ts";
import { until } from "../survey/waits.ts";

const updater = "decision smoke: native Codex update offer";
const offerWaitMs = 30_000;

/** Run the same authenticated survey with a freshly seeded offer and the native PTY guard. */
export async function withNativeUpdateOffer<T>(
  scenario: CodexScenario,
  mark: (stage: RunningStage) => void,
  run: (scenario: CodexScenario) => Promise<T>,
): Promise<T> {
  let offer: CodexUpdateOffer | undefined;
  try {
    return await run({
      ...scenario,
      start: {
        ...scenario.start,
        autoupdate: false,
        configOverrides: [
          ...(scenario.start?.configOverrides ?? []),
          "check_for_update_on_startup=true",
          'tui.status_line=["model-with-reasoning","current-dir"]',
        ],
      },
      prepare(project, sandbox) {
        scenario.prepare?.(project, sandbox);
        offer = codexUpdateOffer(sandbox.home);
      },
      async run(context) {
        mark(updater);
        const update = offer;
        if (!(update && (await until(() => update.skips === 1, offerWaitMs))))
          throw new CanaryCheckFailure(updater);
        await context.session.waitForStatus((status) => status === "ready", offerWaitMs);
        const verifySkip = () => {
          if (
            update.skips !== 1 ||
            update.refusals !== 0 ||
            update.writeErrors !== 0 ||
            readCodexDismissedVersion(context.sandbox.home) !== null
          )
            throw new CanaryCheckFailure(updater);
        };
        verifySkip();
        update.allowComposerWrites();
        mark("survey");
        await scenario.run(context);
        mark(updater);
        verifySkip();
        mark("survey");
      },
    });
  } finally {
    offer?.dispose();
  }
}

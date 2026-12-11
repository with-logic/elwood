/** Exercise the pinned CLI's real updater before driving the idle-escape survey (C-CODEX-12). */
import { CanaryCheckFailure, type RunningStage } from "../../../scripts/canary/stages.ts";
import { readCodexDismissedVersion } from "../codex-update-check.ts";
import {
  type CodexUpdateOffer,
  codexUpdateOffer,
  type UpdateWriteFailure,
} from "../codex-update-offer/index.ts";
import type { CodexScenario } from "../survey/codex-survey.ts";
import { until } from "../survey/waits.ts";

const updater = "decision smoke: native Codex update offer";
// A fresh Codex home can take longer to paint the offer than a resumed session.
const offerWaitMs = 30_000;
const writeStages: Record<UpdateWriteFailure, RunningStage> = {
  EBADF: "decision smoke: Codex update PTY write failed (EBADF)",
  EIO: "decision smoke: Codex update PTY write failed (EIO)",
  EPIPE: "decision smoke: Codex update PTY write failed (EPIPE)",
  other: "decision smoke: Codex update PTY write failed",
};

function verifyWrites(update: CodexUpdateOffer): void {
  if (update.writeFailure) throw new CanaryCheckFailure(writeStages[update.writeFailure]);
  if (update.refusals !== 0)
    throw new CanaryCheckFailure("decision smoke: Codex update input refused");
}

function verifyDismissal(home: string): void {
  let dismissed: string | null;
  try {
    dismissed = readCodexDismissedVersion(home);
  } catch {
    throw new CanaryCheckFailure("decision smoke: Codex update dismissal unreadable");
  }
  if (dismissed !== null)
    throw new CanaryCheckFailure("decision smoke: Codex update dismissal persisted");
}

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
        if (!update) throw new CanaryCheckFailure(updater);
        const skipped = await until(() => {
          verifyWrites(update);
          return update.skips === 1;
        }, offerWaitMs);
        if (!skipped) throw new CanaryCheckFailure("decision smoke: Codex update Skip absent");
        try {
          await context.session.waitForStatus((status) => status === "ready", offerWaitMs);
        } catch {
          verifyWrites(update);
          throw new CanaryCheckFailure("decision smoke: Codex not ready after update Skip");
        }
        verifyWrites(update);
        verifyDismissal(context.sandbox.home);
        update.allowComposerWrites();
        mark("survey");
        try {
          await scenario.run(context);
        } finally {
          verifyWrites(update);
          verifyDismissal(context.sandbox.home);
        }
      },
    });
  } finally {
    offer?.dispose();
  }
}

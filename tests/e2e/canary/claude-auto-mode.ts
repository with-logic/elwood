/** The native half of the Auto Mode offer replay (C-ATTN-09, C-ATTN-10 and C-CLAUDE-27). */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CanaryCheckFailure, type RunningStage } from "../../../scripts/canary/stages.ts";
import { echoesClaudePaste } from "../../../src/claude/accepted-turn.ts";
import {
  claudeAutoModeOfferRuleId,
  isClaudeAutoModeOffer,
} from "../../../src/claude/auto-mode/offer.ts";
import { claudeStagedComposerClearance } from "../../../src/claude/composer/staged-input.ts";
import { isRecord } from "../../../src/core/predicates.ts";
import { parseGlobalConfig } from "../claude-global-config.ts";
import { outputMatcher } from "../output-hold.ts";
import { finishClaudeResume } from "../survey/claude-scenarios.ts";
import type { ClaudeScenario } from "../survey/claude-survey.ts";
import { rememberMarker } from "../survey/marker-reply.ts";
import { sendPrompt } from "../survey/steps.ts";
import { waitFor } from "../wait-for.ts";

/** Seed the worker's private Claude configuration and return a resume scenario that checks
 * the native offer, staged draft and dismissal timestamp on both sides of resume. */
export function withAutoModeResume(
  scenario: ClaudeScenario,
  privateConfigDir: string,
  mark: (stage: RunningStage) => void,
): ClaudeScenario {
  const file = join(privateConfigDir, ".claude.json");
  const read = () => parseGlobalConfig(readFileSync(file, "utf8"), file);
  const dismissedAt = () => {
    const setup = read()["autoModeEnvSetup"];
    return isRecord(setup) && typeof setup["dismissedAt"] === "number"
      ? setup["dismissedAt"]
      : undefined;
  };
  const seededAt = Date.now();
  const config = read();
  const starts = config["numStartups"];
  // In this worker's private home, make the first post-turn offer eligible again.
  writeFileSync(
    file,
    JSON.stringify({
      ...config,
      numStartups: Math.max(5, typeof starts === "number" ? starts : 0),
      autoModeEnvSetup: { denials: 5 },
    }),
    { mode: 0o600 },
  );

  return {
    ...scenario,
    start: { ...scenario.start, permissionMode: "auto", name: "Auto Mode resume" },
    async run(context) {
      const { marker, prompt } = rememberMarker();
      const draft = `First line.\nSecond line.\nThird line.\n${prompt} Do not use tools.`;
      const { session } = context;
      const screen = () => session.terminal.snapshot().text;
      const staged = claudeStagedComposerClearance(() => session.terminal);
      let dismissals = 0;
      let draftSubmits = 0;
      let stops = 0;
      let firstSubmitted = false;
      const chosenYes = outputMatcher(/Yes✔/);
      const openedSetup = outputMatcher(/Spacetotoggle/);
      let affirmativeSetupObserved = false;
      const offOutput = session.on("terminal:data", ({ data }) => {
        affirmativeSetupObserved ||= chosenYes(data) || openedSetup(data);
      });
      const offActivity = session.on("activity", (activity) => {
        if (activity.kind === "startup_prompt" && activity.label === "auto_mode_setup")
          dismissals++;
      });
      const offHook = session.on("hook", (event) => {
        if (event.hook_event_name === "UserPromptSubmit") {
          firstSubmitted = true;
          if (echoesClaudePaste(event.prompt, draft, event)) draftSubmits++;
        }
        if (event.hook_event_name === "Stop") stops++;
      });
      const dismissedOnce = () => dismissals === 1 && !affirmativeSetupObserved;
      const draftSubmittedOnce = () => draftSubmits === 1;
      let offersAfterResume = 0;
      let offResume: (() => void) | undefined;
      try {
        mark("decision smoke: Claude Auto Mode offer or dismissal missing");
        // These five pre-resume waits total 150 s. The resumed turn needs up to 153 s,
        // leaving over 90 s of the 400 s worker timeout for launch, resume and cleanup.
        await session.waitForStatus((status) => status === "ready", 45_000);
        await sendPrompt(context, "Count from 1 to 40, one number per line. No tools.");
        await waitFor(
          () => firstSubmitted && screen().includes("esc to interrupt"),
          "working turn",
          15_000,
        );
        await session.sendKeys(`\u001b[200~${draft}\u001b[201~`);
        await waitFor(
          () => dismissals > 0 && !isClaudeAutoModeOffer(screen()),
          "Auto Mode decline",
          40_000,
        );
        const stamp = dismissedAt();
        const hasFreshDismissalStamp =
          stamp !== undefined && seededAt <= stamp && stamp <= Date.now();
        if (!(hasFreshDismissalStamp && dismissedOnce()))
          throw new CanaryCheckFailure(
            "decision smoke: Claude Auto Mode offer or dismissal missing",
          );

        mark("decision smoke: Claude staged draft turn not confirmed");
        await waitFor(() => stops === 1 && staged(screen()), "staged draft after decline", 10_000);
        await session.sendKeys("\r");
        await waitFor(() => draftSubmittedOnce() && stops >= 2, "staged draft turn", 40_000);
        mark("survey");
        await finishClaudeResume(
          {
            ...context,
            // The second turn must use the session that resume() installs.
            get session() {
              return context.session;
            },
            async resume() {
              const resumed = await context.resume();
              offResume = resumed.on("activity", (event) => {
                if (
                  (event.kind === "attention" && event.label === claudeAutoModeOfferRuleId) ||
                  (event.kind === "startup_prompt" && event.label === "auto_mode_setup")
                )
                  offersAfterResume++;
              });
              return resumed;
            },
          },
          marker,
        );
        if (!draftSubmittedOnce())
          throw new CanaryCheckFailure("decision smoke: Claude staged draft turn not confirmed");
        mark("decision smoke: Claude Auto Mode snooze lost");
        const snoozePreserved = dismissedAt() === stamp && dismissedOnce();
        const offerReappeared =
          offersAfterResume > 0 || isClaudeAutoModeOffer(context.session.terminal.snapshot().text);
        if (!snoozePreserved || offerReappeared)
          throw new CanaryCheckFailure("decision smoke: Claude Auto Mode snooze lost");
        mark("survey");
      } finally {
        offResume?.();
        offHook();
        offActivity();
        offOutput();
      }
    },
  };
}

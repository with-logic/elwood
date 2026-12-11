/** The rejected-turn canary reports each missing or contradictory native signal separately (C-E2E-46). */
import { expect, test } from "vitest";
import { failureStages } from "../../scripts/canary/stages.ts";
import { withLiveSmoke } from "../e2e/canary/live-smoke.ts";
import { expectedPromptEcho } from "../e2e/survey/rejected-prompt.ts";
import { start } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";

const submit = { hook_event_name: "UserPromptSubmit", prompt: expectedPromptEcho.claude };
const rejection = { hook_event_name: "StopFailure", error: "model_not_found" };
const stop = { hook_event_name: "Stop", stop_hook_active: false };

test.each([
  { reason: "no submit", events: [rejection], code: 67 },
  { reason: "two submits", events: [submit, submit, rejection], code: 67 },
  { reason: "wrong echo", events: [{ ...submit, prompt: "another prompt" }, rejection], code: 59 },
  { reason: "missing rejection", events: [submit], code: 68 },
  { reason: "unexpected Stop", events: [submit, rejection, stop], code: 69 },
] as const)("C-E2E-46 the canary reports $reason through worker exit code $code", async ({
  events,
  code,
}) => {
  const { session } = await start();
  const run = withLiveSmoke(
    "claude",
    {
      name: "rejected-turn",
      async run() {
        for (const event of events) {
          const reply = await ptys[0]!.dispatchHook(session.elwoodSessionId, {
            ...event,
            cwd: session.cwd,
            session_id: "native",
            prompt_id: "prompt",
          });
          expect(reply.exitCode).toBe(0);
        }
      },
    },
    () => {},
    () => false,
    () => Promise.reject(new Error("rejected turn cannot have an idle composer")),
  );
  await expect(run({ session, project: { cwd: session.cwd } })).rejects.toMatchObject({
    reason: failureStages[code],
  });
});

/** The rejected-turn canary reports each missing or contradictory native signal separately (C-E2E-46). */
import { expect, test } from "vitest";
import { failureStages } from "../../scripts/canary/stages.ts";
import { withLiveSmoke } from "../e2e/canary/live-smoke.ts";
import { claudePasteEnvelope } from "../fixtures/claude-paste.ts";
import { start } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";

const echoedBody =
  '  Reply exactly: ECHO.\nDo not use tools.\n<\\pasted_content id="abcd">\nEnd of paste.';
const submit = { hook_event_name: "UserPromptSubmit", prompt: echoedBody };
const nativeSessionId = "native";
const wrappedSubmit = { ...submit, prompt: claudePasteEnvelope(echoedBody, "bef3") };
const rejection = { hook_event_name: "StopFailure", error: "model_not_found" };
const stop = { hook_event_name: "Stop", stop_hook_active: false };

test.each([
  { reason: "no submit", events: [rejection], code: 67 },
  { reason: "two submits", events: [submit, submit, rejection], code: 67 },
  { reason: "wrong echo", events: [{ ...submit, prompt: "another prompt" }, rejection], code: 59 },
  {
    reason: "foreign envelope",
    events: [{ ...submit, prompt: claudePasteEnvelope(echoedBody, "aaaa") }, rejection],
    code: 59,
  },
  { reason: "missing rejection", events: [submit], code: 68 },
  { reason: "unexpected Stop", events: [submit, rejection, stop], code: 69 },
] as const)("C-E2E-46 the canary reports $reason through worker exit code $code", async ({
  events,
  code,
}) => {
  await expect(play(events)).rejects.toMatchObject({ reason: failureStages[code] });
});

test.each([
  submit,
  wrappedSubmit,
])("C-E2E-25 the canary accepts a matching Claude paste echo", async (event) => {
  await expect(play([event, rejection])).resolves.toBeUndefined();
});

async function play(events: readonly { readonly hook_event_name: string }[]) {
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
            session_id: nativeSessionId,
            prompt_id: "prompt",
          });
          if (reply.exitCode !== 0) throw new Error("Fake Claude hook was not accepted");
        }
      },
    },
    () => {},
    () => false,
    () => Promise.reject(new Error("rejected turn cannot have an idle composer")),
  );
  await run({ session, project: { cwd: session.cwd } });
}

/** Record the live session evidence for a missing Claude Stop in an e2e test (PRD §12). */
import type { TestContext } from "node:test";
import { echoesClaudePaste } from "../../src/claude/accepted-turn.ts";
import type { ClaudeHookEvent, ClaudeSessionApi } from "../../src/index.ts";
import { waitFor } from "./wait-for.ts";

type TurnSession = Pick<ClaudeSessionApi, "on" | "sendMessage" | "status"> & {
  readonly terminal: { snapshot(): { readonly text: string } };
};

/** Attach as soon as the session starts, before waiting for readiness. */
export function observeClaudeStops(
  t: Pick<TestContext, "after" | "diagnostic">,
  session: TurnSession,
) {
  const started = performance.now();
  const timeline: string[] = [];
  const mark = (event: string) => {
    timeline.push(`${event}@${Math.round(performance.now() - started)}`);
  };
  const hooks: ClaudeHookEvent[] = [];
  mark(`status:${session.status}`);
  t.after(session.on("status", ({ status }) => mark(`status:${status}`)));
  t.after(
    session.on("hook", (event) => {
      hooks.push(event);
      mark(event.hook_event_name);
    }),
  );

  return {
    hooks,
    markTestReadyToSend: () => mark("test-ready-to-send"),
    sendMessage(message: string) {
      const beforeSend = hooks.length;
      mark("send");
      const sent = session.sendMessage(message);
      void sent.then(
        () => mark("sent"),
        () => undefined,
      );
      return {
        sent,
        async waitForStop(
          label: string,
          {
            timeoutMs,
            startHookIndex = beforeSend,
          }: {
            readonly timeoutMs?: number;
            /** First eligible index in the observed hook array, inclusive. */
            readonly startHookIndex?: number;
          } = {},
        ) {
          try {
            return await waitFor(
              () =>
                hooks.find(
                  (event, index) => index >= startHookIndex && event.hook_event_name === "Stop",
                ),
              label,
              timeoutMs,
            );
          } catch (error) {
            const submitted = hooks
              .slice(beforeSend)
              .some(
                (event) =>
                  event.hook_event_name === "UserPromptSubmit" &&
                  echoesClaudePaste(event.prompt, message, event),
              );
            t.diagnostic(
              `${label} timed out with status=${session.status}; UserPromptSubmit for this send=${submitted}\n` +
                `Timeline (ms): ${timeline.join(" ")}\nScreen:\n${session.terminal.snapshot().text}`,
            );
            throw error;
          }
        },
      };
    },
  };
}

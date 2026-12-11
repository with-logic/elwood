/** Replays the release, dropped-write and rejected-turn proofs for each CLI (PRD §5.3, §12). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Each adapter calls the shared release proof inside a Vitest test.
import { expect, test, vi } from "vitest";
import { failureStages } from "../../scripts/canary/stages.ts";
import type { ElwoodAgentKind, ElwoodSessionStatus, ElwoodWarningEvent } from "../../src/index.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { setBackstopInputDroppedForTests } from "../../src/runtime/session/backstop-input-seam.ts";
import { withLiveSmoke } from "../e2e/canary/live-smoke.ts";
import type { E2eSession } from "../e2e/session-events.ts";
import { eventSource } from "../e2e/session-events.ts";
import {
  claudeRejectedPaste,
  expectedPromptEcho,
  paddedPrompt,
} from "../e2e/survey/rejected-prompt.ts";
import { replayTurnHooks } from "./backstop-turn-replay.ts";
import type { FakePty } from "./fake-pty.ts";

export const firstMessage = "Reply exactly: ONE. Do not use tools.";
const secondMessage = "Reply exactly: TWO. Do not use tools.";
export const pasted = (text: string) => [`\x1b[200~${text}\x1b[201~`, "\r"];

export function recordedHooks() {
  const prompts: string[] = [];
  const stops: string[] = [];
  return {
    prompts,
    stops,
    hooks: {
      UserPromptSubmit: ({ prompt }: { prompt: string }): undefined => {
        prompts.push(prompt);
      },
      Stop: (): undefined => {
        stops.push("Stop");
      },
    },
  };
}
type Open = (
  hooks: ReturnType<typeof recordedHooks>["hooks"],
  rejected: boolean,
) => Promise<{
  session: E2eSession;
  pty: FakePty;
  paintComposer(): Promise<void>;
  warnings: ElwoodWarningEvent[];
}>;

export function backstopReleaseTests(agent: ElwoodAgentKind, open: Open) {
  async function release(text: string, mode: "plain" | "drop" | "reject") {
    setConfiguredComposerHiddenForTests(true);
    setBackstopInputDroppedForTests(mode === "drop");
    const turns = recordedHooks();
    const h = await open(turns.hooks, mode === "reject");
    const { session, pty } = h;
    const atBackstop: {
      status: ElwoodSessionStatus;
      writes: string[];
      message: string;
      at: number;
    }[] = [];
    eventSource(session).on("warning", (warning) => {
      if (warning.code === "initial_ready_backstop")
        atBackstop.push({
          status: session.status,
          writes: [...pty.writes],
          message: warning.message,
          at: Date.now(),
        });
    });
    const sent = session.sendMessage(text);
    void sent.catch(() => {});
    const firstFrame = Date.now();
    await h.paintComposer();
    if (agent === "codex") expect(session.terminal.snapshot().text).toContain("v0.174.0");
    await vi.advanceTimersByTimeAsync(14_999);
    expect(atBackstop).toEqual([]);
    expect(pty.writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(atBackstop).toEqual([
      {
        status: "blocked",
        writes: [],
        at: firstFrame + 15_000,
        message: expect.stringContaining("within 15 seconds of the first frame"),
      },
    ]);
    await vi.advanceTimersByTimeAsync(1_000);
    await sent;
    return {
      ...h,
      ...turns,
      unconfirmed: () => h.warnings.filter((w) => w.code === "backstop_input_unconfirmed"),
    };
  }

  test(`C-E2E-42 ${agent} submits held input once at the backstop and answers two turns`, async () => {
    const h = await release(firstMessage, "plain");
    expect(h.pty.writes).toEqual(pasted(firstMessage));
    await replayTurnHooks(agent, h.session, h.pty, firstMessage, 1);
    expect(h.session.status).toBe("ready");
    const sent = h.session.sendMessage(secondMessage);
    await vi.advanceTimersByTimeAsync(1_000);
    await sent;
    expect(h.pty.writes).toEqual([...pasted(firstMessage), ...pasted(secondMessage)]);
    await replayTurnHooks(agent, h.session, h.pty, secondMessage, 2);
    expect(h.session.status).toBe("ready");
    expect(h.prompts).toEqual([firstMessage, secondMessage]);
    expect(h.stops).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(35_000);
    expect(h.unconfirmed()).toEqual([]);
  });

  test(`C-E2E-45 ${agent} reports lost backstop input once without including it`, async () => {
    const h = await release("Reply exactly: LOST. Do not use tools.", "drop");
    await vi.advanceTimersByTimeAsync(28_999);
    expect(h.unconfirmed()).toEqual([]);
    await vi.advanceTimersByTimeAsync(20_001);
    expect(h.unconfirmed()).toHaveLength(1);
    const message = h.unconfirmed()[0]?.message;
    expect(message).toContain(`${agent === "claude" ? "Claude" : "Codex"}'s UserPromptSubmit`);
    expect(message).toContain("30 seconds");
    expect(message).not.toContain("LOST");
    expect(h.pty.writes).toEqual([]);
    expect(h.prompts).toEqual([]);
  });

  test.each([
    true,
    false,
  ])(`C-E2E-46 ${agent} confirms only a matching rejected prompt echo (matches %s)`, async (matches) => {
    const submitted = agent === "claude" ? claudeRejectedPaste : paddedPrompt;
    const h = await release(submitted, "reject");
    expect(h.pty.writes).toEqual(pasted(submitted));
    const echo = matches ? expectedPromptEcho[agent] : "unrelated prompt";
    const verify = withLiveSmoke(
      agent,
      {
        name: "rejected-turn",
        run: async () => {
          await replayTurnHooks(agent, h.session, h.pty, echo, 1, true);
          await vi.advanceTimersByTimeAsync(35_000);
        },
      },
      () => {},
      () => false,
      () => Promise.reject(new Error("rejected turn cannot have an idle composer")),
    );
    const checked = verify({ session: h.session, project: { cwd: h.session.cwd } });
    if (matches) await checked;
    else await expect(checked).rejects.toMatchObject({ reason: failureStages[59] });
    expect(h.prompts).toEqual([echo]);
    expect(h.stops).toEqual([]);
    expect(h.unconfirmed()).toHaveLength(matches ? 0 : 1);
  });
}

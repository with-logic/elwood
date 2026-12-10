/**
 * Real Codex, as installed, launched without `autotrust` in a new Git repository its private home
 * has not trusted, draws Folder access, and the host declines it with Back through
 * `answerDialog()`. Codex then shows its Agent Command Center, split beside a session preview in
 * Elwood's default terminal and full width at 70 and 40 columns. The answer resolves there, and a
 * message queued at start stays queued and is never typed into it, through two of the host's
 * 15-second backstops, nor does the session reach `ready` (PRD §5.13, C-ATTN-07, C-E2E-51). A
 * raw Escape on Folder access, whose choice Elwood cannot know, leads to the same Command Center
 * and keeps the message held there too (§5.3, C-API-76). Like a person's, it comes once the
 * prompt has stopped repainting: Codex exits when a lone Escape arrives while it drains input
 * as the prompt paints (docs/cli-behavior.md). A bogus model keeps any stray turn from using
 * quota, and Codex's `UserPromptSubmit` hook records a stray prompt before the model rejects
 * it, so `turns.prompts` still catches one.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { codexStartupDenylistMatchers } from "../../src/codex/session/startup-denylist.ts";
import { isCodexAgentCommandCenter } from "../../src/codex/workspace-trust/command-center-frame.ts";
import type { ElwoodSessionStatus, ElwoodWarningEvent } from "../../src/index.ts";
import { recordTurns, releaseBackstopMs } from "./backstop-release.ts";
import { startUntrustedCodex } from "./codex-trust-lag.ts";
import { codexAuthMissing, skipIf, skipReason, waitFor } from "./helpers.ts";
import { waitForQuietScreen } from "./quiet-screen.ts";

/** Under load, 0.164 painted its gate up to 30.6 s after first output (docs/cli-behavior.md). */
const gateWithinMs = 45_000;
/** `answerDialog()`'s deadline: Codex draws its Agent Command Center well within it. */
const answerWithinMs = 15_000;
/** The host's answer or keys re-arm the release a backstop later; wait out a second backstop. */
const heldForMs = 2 * releaseBackstopMs + 5_000;
/** The tail of the screen a failure reports. */
const screenTailChars = 2_000;
const ONE = "Reply exactly: ONE. Do not use tools.";

/** Each width's layout: its title row, and whether a pane border splits it (docs/cli-behavior.md). */
const layouts = [
  { cols: undefined, title: /^ {2}Command Center {2}by /, split: true },
  { cols: 70, title: /^ {2}Agent command center {2}Group: /, split: false },
  { cols: 40, title: /^ {2}Command Center {2}by /, split: false },
] as const;

const cases = [
  ...layouts.map((layout) => ({ ...layout, decline: "answerDialog" as const })),
  { ...layouts[0], decline: "escape" as const },
];

for (const { cols, title, split, decline } of cases) {
  const width = cols === undefined ? "Elwood's default width" : `${cols} columns`;
  const declined = decline === "escape" ? "takes a raw Escape on" : "confirms Back on";
  test(`C-E2E-51 real Codex ${declined} Folder access at ${width} and keeps held input off its Agent Command Center`, {
    skip: skipIf(skipReason("codex"), codexAuthMissing()),
    timeout: gateWithinMs + answerWithinMs + heldForMs + 60_000,
  }, async (t) => {
    const { turns, hooks } = recordTurns();
    const { session, launch } = await startUntrustedCodex(t, {
      ...(cols !== undefined && { cols }),
      startOptions: { readinessBackstopMs: releaseBackstopMs, hooks, autotrust: false },
    });
    const statuses: ElwoodSessionStatus[] = [session.status];
    session.on("status", ({ status }) => statuses.push(status));
    const warnings: ElwoodWarningEvent["code"][] = [];
    session.on("warning", ({ code }) => warnings.push(code));
    // The launch shell can export a real key, which Codex's sign-in pages show unmasked.
    const screen = () => {
      const text = session.terminal.snapshot().text;
      return codexStartupDenylistMatchers.signInScreen(text)
        ? "[sign-in screen withheld]"
        : text.slice(-screenTailChars);
    };
    const state = () =>
      `writes ${JSON.stringify(launch.writes)}, statuses ${statuses.join(" → ")}, screen:\n${screen()}`;
    const failWithState = (error: unknown): never => {
      throw new Error(`${String(error)}; ${state()}`, { cause: error });
    };
    let settled = false;
    const queued = session.sendMessage(ONE).finally(() => {
      settled = true;
    });
    // The test ends with this send still queued; teardown rejects it.
    queued.catch(() => {});
    const request = await waitFor(
      async () => (await session.listDialogs()).find((dialog) => dialog.kind === "trust"),
      "Folder access listed",
      gateWithinMs,
    ).catch(failWithState);
    if (decline === "escape") {
      assert.ok(await waitForQuietScreen(session), `Folder access kept repainting: ${state()}`);
      await session.sendKeys("\u001b");
      await waitFor(
        () => isCodexAgentCommandCenter(session.terminal.snapshot()) || undefined,
        "the Agent Command Center",
        answerWithinMs,
      ).catch(failWithState);
    } else {
      const back = request.choices.find((choice) => choice.label.startsWith("Back"));
      assert.ok(back, `Folder access offered no Back: ${JSON.stringify(request.choices)}`);
      await session
        .answerDialog(request.id, back.id, { timeoutMs: answerWithinMs })
        .catch(failWithState);
    }
    const center = session.terminal.snapshot();
    assert.ok(isCodexAgentCommandCenter(center), state());
    // Each width draws its own layout; the default is wide enough for the split view.
    assert.ok(cols === undefined ? center.cols >= 100 : center.cols === cols, state());
    assert.match(center.lines[0] ?? "", title, state());
    assert.equal(center.lines[0]?.includes("│"), split, state());
    const answeredAt = launch.writes.length;
    await new Promise((resolve) => setTimeout(resolve, heldForMs));
    assert.ok(warnings.includes("initial_ready_backstop"), `the backstop never fell: ${state()}`);
    assert.ok(
      isCodexAgentCommandCenter(session.terminal.snapshot()),
      `Codex left its Agent Command Center: ${state()}`,
    );
    assert.deepEqual(
      launch.writes.slice(answeredAt),
      [],
      `Elwood wrote to the Agent Command Center: ${state()}`,
    );
    assert.ok(!launch.writes.some((data) => data.includes(ONE)), `ONE was typed: ${state()}`);
    assert.equal(settled, false, `the queued send settled: ${state()}`);
    assert.deepEqual(turns.prompts, [], state());
    assert.ok(!statuses.includes("ready"), `the session became ready: ${state()}`);
    assert.equal(session.status, "blocked", state());
  });
}

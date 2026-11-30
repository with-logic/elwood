/**
 * Real-CLI proof that a host answers a listed Codex update offer with `answerDialog()`
 * (PRD §5.13 "Codex update answers", C-ATTN-13, C-E2E-36). As in C-E2E-33, Codex never
 * receives Elwood's own `Skip` key, so the skip's retries end with the offer listed.
 * `Update now` is refused without a write, and the host's `Skip` answer is typed under the
 * skip's own checks. The offer's default is `› 1. Update now`, so no Enter may reach it.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { type CodexSessionApi, type ElwoodDialogEvent, startCodex } from "../../src/index.ts";
import { probeCommandTimeoutMs, probeLaunchTimeoutMs } from "../../src/runtime/probe/index.ts";
import { waitForCondition } from "./bounded-steps.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import { readCodexDismissedVersion } from "./codex-update-check.ts";
import { inputProblems, noInputProblems } from "./codex-update-offer/checks.ts";
import { codexUpdateOffer } from "./codex-update-offer/index.ts";
import { firstLaunchOfferMs, testEndReserveMs } from "./codex-update-offer/timing.ts";
import {
  codexAuthMissing,
  makeProject,
  sandboxedCodexHome,
  skipIf,
  skipNow,
  skipReason,
} from "./helpers.ts";

// No turn runs, so no model quota is spent. The update check stays on (Codex's default).
const CODEX_CONFIG = 'model = "gpt-6-luna"\ncheck_for_update_on_startup = true\n';

// Once Codex paints the offer, Elwood's skip waits 500 ms for its first key and retries for
// 5 s before the offer is raised; the rest absorbs a loaded machine's late frames.
const RAISE_AFTER_PAINT_MS = 15_000;
const READY_MS = 45_000;
const LAUNCHES_MS = probeLaunchTimeoutMs + probeCommandTimeoutMs;
const TEST_TIMEOUT_MS =
  firstLaunchOfferMs + RAISE_AFTER_PAINT_MS + 2 * READY_MS + LAUNCHES_MS + testEndReserveMs;

test("C-E2E-36 a host answers a listed Codex update offer with Skip, and Update now is refused", {
  skip: skipIf(skipReason("codex"), codexAuthMissing()),
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const project = makeProject("codex");
  const sandbox = sandboxedCodexHome(project, CODEX_CONFIG);
  let session: CodexSessionApi | undefined;
  const launches = codexLaunches();
  let hostAnswering = false;
  const input = codexUpdateOffer(sandbox.home, { withholdSkips: () => !hostAnswering });
  await runCodexTest({ sessions: () => [session], sandbox, launches }, async () => {
    const unsupported = await input.unsupported(project.cwd);
    if (unsupported !== undefined) return skipNow(t, unsupported);
    input.arm();
    const active = await launches.track(
      startCodex({
        cwd: project.cwd,
        stateDir: project.stateDir,
        sandbox: "read-only",
        approvalPolicy: "never",
        autotrust: true,
      }),
    );
    session = active;
    const events: ElwoodDialogEvent[] = [];
    active.on("dialog", (event) => {
      events.push(event);
    });
    await waitForCondition(
      active,
      () => events.length > 0,
      "the offer raised",
      firstLaunchOfferMs + RAISE_AFTER_PAINT_MS,
    );
    const [request, ...others] = await active.listDialogs();
    assert.deepEqual(others, []);
    assert.equal(request?.kind, "update");
    const choice = (label: RegExp) => {
      const found = request.choices.find((option) => label.test(option.label));
      assert.ok(found, `no choice matches ${label}`);
      return found;
    };
    const withheld = input.withheld.length;
    assert.ok(withheld > 0, "Elwood wrote no Skip key for the test to withhold");
    await assert.rejects(active.answerDialog(request.id, choice(/^Update now/).id), {
      code: "invalid_dialog_answer",
    });
    assert.deepEqual(await active.listDialogs(), [request]);
    // From here the offer takes the host's Skip digit; the guard refuses any other key.
    hostAnswering = true;
    await active.answerDialog(request.id, choice(/^Skip$/).id, { timeoutMs: READY_MS });
    await waitForCondition(active, () => events.length > 1, "the offer closed", READY_MS);
    await active.waitForStatus((status) => status === "ready", READY_MS);
    assert.deepEqual(
      events.map((event) => [event.phase, event.phase === "closed" ? event.reason : undefined]),
      [
        ["raised", undefined],
        ["closed", "cleared"],
      ],
    );
    assert.deepEqual(await active.listDialogs(), []);
    // Update now wrote nothing: no key was refused or withheld after it, and only the
    // host's Skip digit reached Codex.
    assert.deepEqual(inputProblems(input), noInputProblems);
    assert.equal(input.withheld.length, withheld);
    assert.deepEqual(input.skips, [String(request.choices.indexOf(choice(/^Skip$/)) + 1)]);
    assert.equal(readCodexDismissedVersion(sandbox.home), null);
  }).finally(() => input.dispose());
});

/**
 * A trust prompt the host answers, with raw keys or an accepting `answerDialog()` call, holds
 * input until a full backstop after the answer and not from it, once no frame draws the prompt;
 * one that left the screen with no answer at all holds input past the backstop (PRD §5.3, §5.4,
 * C-API-76, C-TRUST-01). The answered prompt still holds when the backstop falls, so no screen is
 * reported then. Codex's composer is repainted with its input cursor hidden, so no answer is
 * verified, and its configured composer evidence is hidden.
 */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The tests share their launch and release steps, which assert as they go.
import { afterEach, expect, test, vi } from "vitest";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { startupScreenReports } from "../helpers/backstop-session.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";
import { legacyTrustFor } from "./launch-trust-frames.ts";
import { menu } from "./workspace-trust-discovery-fixture.ts";

afterEach(() => setConfiguredComposerHiddenForTests(false));

const held = "held behind the host's answer";
/** The host answers this long after its prompt, so a backstop after the answer is a later one. */
const answerAfterMs = 5_000;
/** From the re-armed backstop to its paste: the frame's re-read. */
const releaseSettleMs = 100;
/** From the paste to its Enter. */
const enterWithinMs = 4_000;

/** A session the host must answer, its trust prompt on screen and a message queued. */
async function awaitingTheHost(prompt: (cwd: string) => string) {
  setConfiguredComposerHiddenForTests(true);
  const launched = await start({ autotrust: false });
  const sent = launched.session.sendMessage(held);
  sent.catch(() => {});
  await launched.paint(prompt(launched.cwd));
  expect(launched.statuses).toContain("blocked");
  await vi.advanceTimersByTimeAsync(answerAfterMs);
  return { ...launched, sent };
}

/** Codex's composer back without its input cursor, then a full backstop after `answeredAt`. */
async function expectReleaseAfterAnswer(
  launched: Awaited<ReturnType<typeof awaitingTheHost>>,
  answeredAt: number,
) {
  await launched.paint(codexTty(codexComposer, false));
  const sinceAnswer = (ms: number) => vi.advanceTimersByTimeAsync(answeredAt + ms - Date.now());
  const pasted = () => launched.writes().some((data) => data.includes(held));
  await sinceAnswer(backstopMs - 1);
  expect(pasted()).toBe(false);
  await sinceAnswer(backstopMs + releaseSettleMs);
  expect(pasted()).toBe(true);
  // The Enter follows once the paste has settled.
  await vi.advanceTimersByTimeAsync(enterWithinMs);
  await launched.sent;
  expect(launched.writes().slice(-2)).toEqual([paste(held), "\r"]);
  expect(launched.statuses).toContain("ready");
  // The answer re-armed the release, so its prompt still held when the backstop fell.
  expect(startupScreenReports(launched.activities)).toEqual([]);
}

test("C-API-76 C-TRUST-01 a trust prompt the host answered with raw keys stops holding a backstop after them", async () => {
  const launched = await awaitingTheHost((cwd) => tty(legacyTrustFor(cwd)));
  const answeredAt = Date.now();
  await launched.session.sendKeys("1\r");
  expect(launched.writes()).toEqual(["1\r"]);
  await expectReleaseAfterAnswer(launched, answeredAt);
});

test("C-API-76 C-TRUST-01 a trust prompt the host answered with answerDialog stops holding a backstop after it", async () => {
  const launched = await awaitingTheHost(menu);
  const [request] = await launched.session.listDialogs();
  if (request?.kind !== "trust") throw new Error("Expected a verified workspace trust request");
  const answeredAt = Date.now();
  launched.session.answerDialog(request.id, request.choices[0]!.id).catch(() => {});
  // Only the accepting Enter answers the prompt, once its Git proof has been read.
  await vi.waitFor(() => expect(launched.writes()).toEqual(["\r"]));
  await expectReleaseAfterAnswer(launched, answeredAt);
});

test("C-API-76 C-TRUST-01 a trust prompt that left the screen with no answer still holds input", async () => {
  const { paint, statuses, writes } = await awaitingTheHost((cwd) => tty(legacyTrustFor(cwd)));
  await paint(codexTty(codexComposer, false));
  await vi.advanceTimersByTimeAsync(3 * backstopMs);
  expect(writes()).toEqual([]);
  expect(statuses).not.toContain("ready");
});

test("C-API-76 C-TRUST-01 raw keys on another screen answer no trust prompt that left", async () => {
  const { paint, session, statuses, writes } = await awaitingTheHost((cwd) =>
    tty(legacyTrustFor(cwd)),
  );
  await paint(codexTty(codexComposer, false));
  await session.sendKeys("x");
  await vi.advanceTimersByTimeAsync(3 * backstopMs);
  expect(writes()).toEqual(["x"]);
  expect(statuses).not.toContain("ready");
});

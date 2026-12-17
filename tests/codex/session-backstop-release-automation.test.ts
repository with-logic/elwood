/** Automatic trust waits for composer evidence beyond the readiness backstop (PRD §5.3). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Every test's shared launch checks the trust answer it relies on.

import { afterEach, expect, test, vi } from "vitest";
import type { CodexHookEventFor } from "../../src/codex/hooks/index.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { legacyTrustFor } from "./launch-trust-frames.ts";

afterEach(() => setConfiguredComposerHiddenForTests(false));

const held = "held behind the trust answer";
/** The pastes written: queued input, never the trust answers automation types. */
const pastes = (writes: readonly string[]) => writes.filter((data) => data.includes("\u001b[200~"));

/** Answer the trust prompt, then leave Codex's composer up without its input cursor. */
async function answeredThenUnverified() {
  setConfiguredComposerHiddenForTests(true);
  const launched = await start({ autotrust: true });
  const sent = launched.session.sendMessage(held);
  // A test that leaves the prompt up tears the session down with this send still queued.
  sent.catch(() => {});
  await launched.paint(tty(legacyTrustFor(launched.cwd)));
  expect(launched.writes()).toEqual(["1\r"]);
  // Codex's composer is back, but not its input cursor, so the answer is never verified.
  await launched.paint(codexTty(codexComposer, false));
  return { ...launched, sent };
}

test("C-API-76 C-TRUST-01 an answered trust prompt holds input past the backstop until its composer paints", async () => {
  const { sent, paint, statuses, writes } = await answeredThenUnverified();
  await vi.advanceTimersByTimeAsync(backstopMs - 1_000);
  expect(writes()).toEqual(["1\r"]);
  expect(statuses).not.toContain("ready");
  await vi.advanceTimersByTimeAsync(5_000);
  expect(writes()).toEqual(["1\r"]);
  setConfiguredComposerHiddenForTests(false);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual(["1\r", paste(held), "\r"]);
  expect(statuses).toContain("ready");
});

test("C-API-76 C-TRUST-01 a trust prompt drawn again after its answer gets nothing queued at the backstop", async () => {
  const { cwd, paint, statuses, writes } = await answeredThenUnverified();
  await vi.advanceTimersByTimeAsync(5_000);
  await paint(tty(legacyTrustFor(cwd)));
  await vi.advanceTimersByTimeAsync(backstopMs);
  expect(pastes(writes())).toEqual([]);
  expect(statuses).not.toContain("ready");
});

const second = "not into the trust prompt";
const wroteSecond = (writes: readonly string[]) => writes.some((data) => data.includes(second));

test("C-API-76 a prompt sent while the answered trust prompt holds input waits for a verified composer", async () => {
  const { session, paint, writes } = await answeredThenUnverified();
  session.sendPrompt(second).catch(() => {});
  await vi.advanceTimersByTimeAsync(backstopMs - 1_000);
  expect(writes()).toEqual(["1\r"]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(writes()).toEqual(["1\r"]);
  setConfiguredComposerHiddenForTests(false);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  // The explicit prompt acquired the slot before the startup gate opened.
  expect(writes()).toEqual(["1\r", paste(second), "\r"]);
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    cwd: session.cwd,
    session_id: "codex-1",
    hook_event_name: "UserPromptSubmit",
    prompt: second,
    turn_id: "after-trust",
  } satisfies CodexHookEventFor<"UserPromptSubmit">);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual(["1\r", paste(second), "\r", paste(held), "\r"]);
});

/** The release pasted the queued message; `sendPrompt` writes even while its turn runs. */
async function released() {
  const launched = await answeredThenUnverified();
  await vi.advanceTimersByTimeAsync(backstopMs + 5_000);
  expect(launched.writes()).toEqual(["1\r"]);
  setConfiguredComposerHiddenForTests(false);
  await launched.paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await launched.sent;
  expect(launched.writes()).toEqual(["1\r", paste(held), "\r"]);
  return launched;
}

test("C-API-76 a prompt sent after the release is written", async () => {
  const { session, paint, writes } = await released();
  await paint(codexTty(codexComposer));
  session.sendPrompt(second).catch(() => {});
  await vi.advanceTimersByTimeAsync(2_000);
  expect(wroteSecond(writes())).toBe(true);
});

test("C-API-76 C-TRUST-01 a trust prompt drawn again after the release gets nothing queued", async () => {
  const { cwd, paint, session, writes } = await released();
  await paint(tty(legacyTrustFor(cwd)));
  session.sendPrompt(second).catch(() => {});
  await vi.advanceTimersByTimeAsync(backstopMs);
  expect(pastes(writes())).toEqual([paste(held)]);
  expect(wroteSecond(writes())).toBe(false);
});

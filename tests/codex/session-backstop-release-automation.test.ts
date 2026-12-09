/**
 * Startup automation holds the backstop's release in a real session (PRD §5.4, C-API-76): with
 * autotrust answering Codex's trust prompt, Codex's composer repainted with its cursor still
 * hidden ends the dialog's own hold but not the automation, which holds input past the backstop;
 * the cursor's return ends the automation, and the release falls on the composer, whose
 * configured evidence is hidden.
 */
import { afterEach, expect, test, vi } from "vitest";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { paste, start } from "./backstop-harness.ts";
import { legacyTrustFor } from "./launch-trust-frames.ts";

afterEach(() => setConfiguredComposerHiddenForTests(false));

test("C-API-76 startup automation still answering the trust prompt holds the release past the backstop", async () => {
  setConfiguredComposerHiddenForTests(true);
  const { cwd, session, statuses, paint, writes } = await start({ autotrust: true });
  const sent = session.sendMessage("held behind the trust answer");
  await paint(tty(legacyTrustFor(cwd)));
  expect(writes()).toEqual(["1\r"]);
  // Codex is still applying the answer: its composer is back, but not its input cursor.
  await paint(codexTty(codexComposer, false));
  await vi.advanceTimersByTimeAsync(70_000);
  expect(writes()).toEqual(["1\r"]);
  expect(statuses).not.toContain("ready");
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_100);
  await sent;
  expect(writes()).toEqual(["1\r", paste("held behind the trust answer"), "\r"]);
  expect(statuses).toContain("ready");
});

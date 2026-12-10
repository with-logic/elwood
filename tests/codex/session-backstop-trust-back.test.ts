/**
 * Declining Codex's workspace trust keeps queued input held past the initial-readiness backstop:
 * Back through `answerDialog()` answers nothing, whatever screen Codex draws next, and a raw
 * Escape, whose choice Elwood cannot know, holds while Codex shows its Agent Command Center
 * (PRD §5.3, §5.4, §5.13, C-ATTN-07, C-API-76). Codex's configured composer evidence is hidden.
 */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The tests share their launch and hold checks, which assert as they go.
import { afterEach, expect, test, vi } from "vitest";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";
import { menu } from "./workspace-trust-discovery-fixture.ts";

afterEach(() => setConfiguredComposerHiddenForTests(false));

const held = "held behind the declined trust prompt";

/** A session the host must answer, Folder access on screen with Back selected and a message queued. */
async function awaitingTheHost() {
  setConfiguredComposerHiddenForTests(true);
  const launched = await start({ autotrust: false });
  const sent = launched.session.sendMessage(held);
  sent.catch(() => {});
  await launched.paint(
    menu(launched.cwd, "folder-access-no-hook-bypass")
      .replace("› 1.", "  1.")
      .replace("  2.", "› 2."),
  );
  expect(launched.statuses).toContain("blocked");
  return launched;
}
type Launched = Awaited<ReturnType<typeof awaitingTheHost>>;

const commandCenter = (launched: Launched) => {
  const rule = "─".repeat(launched.session.terminal.snapshot().cols - 4);
  return tty(`  Agent command center  Group: Status\n   All 10   Needs you 2\n  ${rule}`);
};
/** Codex's composer, its input cursor hidden: a screen Elwood cannot read. */
const unreadComposer = () => codexTty(codexComposer, false);

/** `next` on screen, then three backstops with nothing queued typed into it. */
async function expectHeldOn(launched: Launched, next: string) {
  await launched.paint(next);
  await vi.advanceTimersByTimeAsync(3 * backstopMs);
  expect(launched.writes().some((data) => data.includes(paste(held)))).toBe(false);
  expect(launched.statuses).not.toContain("ready");
}

test.each([
  ["the Agent Command Center", commandCenter],
  ["a screen Elwood cannot read", unreadComposer],
])("C-ATTN-07 C-API-76 Back through answerDialog keeps queued input held past the backstop on %s", async (_, next) => {
  const launched = await awaitingTheHost();
  const [request] = await launched.session.listDialogs();
  if (request?.kind !== "trust") throw new Error("Expected a verified workspace trust request");
  launched.session.answerDialog(request.id, request.choices[1]!.id).catch(() => {});
  // Back's Enter is written once its Git proof has been read.
  await vi.waitFor(() => expect(launched.writes()).toEqual(["\r"]));
  await expectHeldOn(launched, next(launched));
});

test("C-ATTN-07 C-API-76 a raw Escape keeps queued input off the Agent Command Center past the backstop", async () => {
  const launched = await awaitingTheHost();
  await launched.session.sendKeys("\u001b");
  await expectHeldOn(launched, commandCenter(launched));
});

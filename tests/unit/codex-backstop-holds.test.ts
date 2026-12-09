/**
 * Codex's startup holds from the initial-readiness backstop: a trust prompt that raw caller input
 * answered stops holding once no frame draws it, except while Codex shows its Agent Command
 * Center, where its Back leads and raw keys may have declined trust (PRD §5.3, §5.4, C-API-76).
 */
import { expect, test } from "vitest";
import { CodexStartupPromptResponder } from "../../src/codex/startup-prompts.ts";
import type { CodexWorkspaceTrustHooks } from "../../src/codex/workspace-trust/hooks.ts";
import { codexTrust } from "../fixtures/trust-composer.ts";
import { launchFolderAdmitted } from "../fixtures/workspace-trust-hooks.ts";

const trustFrame = `${codexTrust}\n› 1. Yes, continue\n  2. No, quit`;
const ignore = () => undefined;
/** A screen after the prompt; whether Codex shows its Command Center is the hooks' to say. */
const elsewhere = "Welcome to a Codex Elwood has never seen";

/** A manual-trust prompt held for a person, answered by raw input, then left behind. */
function answeredThenLeft(hooks?: CodexWorkspaceTrustHooks) {
  const responder = new CodexStartupPromptResponder(
    "s1",
    false,
    ignore,
    undefined,
    undefined,
    hooks,
  );
  responder.handle(trustFrame, ignore);
  responder.callerInput();
  responder.handle(elsewhere, ignore);
  return responder;
}

test.each([
  ["without workspace hooks", undefined],
  ["with the Command Center not shown", launchFolderAdmitted],
])("C-API-76 an answered trust prompt that left holds nothing from the backstop, %s", (_, hooks) => {
  const responder = answeredThenLeft(hooks);
  expect(responder.inputBlocking).toBe(true);
  expect(responder.fromBackstop).toEqual({ inputBlocking: false, blockedPrompt: undefined });
});

test("C-API-76 Codex's Agent Command Center keeps an answered trust prompt's hold", () => {
  // `commandCenterShown` reads the live terminal, so here the hooks say Codex shows it.
  const responder = answeredThenLeft({ ...launchFolderAdmitted, commandCenterShown: () => true });
  expect(responder.fromBackstop).toEqual({ inputBlocking: true, blockedPrompt: "workspace_trust" });
});

test("C-API-76 an unanswered trust prompt keeps its hold from the backstop", () => {
  const responder = new CodexStartupPromptResponder("s1", false, ignore);
  responder.handle(trustFrame, ignore);
  responder.handle(elsewhere, ignore);
  expect(responder.fromBackstop.inputBlocking).toBe(true);
});

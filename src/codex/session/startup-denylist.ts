/**
 * Codex's startup denylist (PRD §5.4, C-ATTN-14, `docs/cli-behavior.md`): the sign-in screen,
 * where Enter starts a sign-in (C-E2E-31), and every page after it, which all share its welcome
 * header, such as the API key page, where Enter saves the pasted text as the key; the update
 * offer, where Enter installs a new Codex, as a queued prompt's Enter did on 0.167.2; and the
 * trust prompt, both before and since 0.164, where Enter trusts the folder. Codex's passive
 * `Update available!` notice above a working composer is no offer, so it is not listed.
 */
import { createStartupDenylistMatcher } from "../../runtime/readiness/startup-denylist.ts";

export const codexDeniedStartupScreen = createStartupDenylistMatcher(
  new RegExp(
    [
      "Sign in with ChatGPT",
      "Welcome to Codex, OpenAI's",
      "Update now",
      "Trust and continue",
      "Do you trust the contents of this directory",
    ].join("|"),
  ),
);

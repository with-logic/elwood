/**
 * Codex's startup denylist (PRD §5.4, C-ATTN-14, `docs/cli-behavior.md`): the sign-in screen,
 * where Enter starts a sign-in (C-E2E-31), and every page after it, which all share its welcome
 * header, such as the API key page, where Enter saves the pasted text as the key; the update
 * offer, where Enter installs a new Codex, as a queued prompt's Enter did on 0.167.2; and the
 * trust prompt, both before and since 0.164, where Enter trusts the folder. Codex's passive
 * `Update available!` notice above a working composer is no offer, so it is not listed. The
 * sign-in entries also mark the screens after which no startup report carries a screen
 * (C-ATTN-06).
 */
import { createStartupDenylistMatcher } from "../../runtime/readiness/startup-denylist.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { softWrappedLiveText } from "../../terminal/snapshot.ts";

/**
 * The sign-in screen and every page after it, whose screen text startup activity never
 * carries: its API key page shows a key from `OPENAI_API_KEY` unmasked (C-ATTN-06).
 */
const codexSignInPhrases = ["Sign in with ChatGPT", "Welcome to Codex, OpenAI's"];
const matchesSignInLabel = createStartupDenylistMatcher(codexSignInPhrases);

function matchesCodexSignInScreen(frame: string, terminal?: ElwoodTerminal): boolean {
  return (
    matchesSignInLabel(frame) ||
    (terminal !== undefined && matchesSignInLabel(softWrappedLiveText(terminal.xterm)))
  );
}

export const matchesCodexStartupDenylist = createStartupDenylistMatcher([
  ...codexSignInPhrases,
  "Update now",
  "Trust and continue",
  "Do you trust the contents of this directory",
]);

/**
 * The gate's matchers built from Codex's startup denylist: the whole list and its sign-in
 * entries (C-ATTN-06, C-ATTN-14).
 */
export const codexStartupDenylistMatchers = {
  matchesStartupDenylist: matchesCodexStartupDenylist,
  signInScreen: matchesSignInLabel,
  credentialScreen: matchesCodexSignInScreen,
} as const;

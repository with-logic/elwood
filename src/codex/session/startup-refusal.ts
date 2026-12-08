/**
 * Codex's startup refusal list (PRD §5.4, C-ATTN-14, `docs/cli-behavior.md`): the sign-in
 * screen, where Enter starts a sign-in (C-E2E-31), and every page after it, which all share its
 * welcome header, such as the API key page, where Enter saves the pasted text as the key; the
 * update offer, where Enter installs a new Codex, as a queued prompt's Enter did on 0.167.2; and
 * the trust prompt, both before and since 0.164, where Enter trusts the folder. Its passive `Update available!` notice above a working composer
 * is no offer, so that phrase is not on the list.
 */
import { createStartupRefusal } from "../../runtime/readiness/startup-refusal.ts";
import { unquotedRows } from "../screen/clearance.ts";

const phrases =
  /Sign in with ChatGPT|Welcome to Codex, OpenAI's|Update now|Trust and continue|Do you trust the contents of this directory/;

/** A replied or prompted phrase in the transcript above the composer is no refused screen. */
export const codexRefusedStartupScreen = createStartupRefusal(phrases, (rows) =>
  unquotedRows(rows, true),
);

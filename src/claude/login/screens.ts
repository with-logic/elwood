/**
 * Screen matchers for Claude's interactive `/login` flow (PRD §5.3, C-API-43).
 * Each regex recognizes one stage of the real CLI flow so the driver can detect
 * which screen is showing and react. Matched on the rendered snapshot text; the
 * literal strings mirror the CLI's own wording (v2.1.x).
 */

import { normalizedScreenText } from "../../core/screen-text.ts";

/** The "Select login method" list that `/login` shows before authorizing. */
export const methodPickerVisible = /select login method/i;

/** The screen that offers/opens the browser authorization URL. */
export const authUrlVisible =
  /authenticate your account at|browser didn'?t open|opening browser to authorize|if the browser didn'?t open, visit/i;

/** The manual authorization-code entry prompt (default account flow). */
export const pasteCodePrompt = /paste code here/i;

/** A successful login. */
export const loginSucceeded = /login successful|logged in as/i;

/** An explicit login failure or a rejected/invalid authorization code. */
export const loginFailed =
  /login failed|oauth (?:login failed|error)|invalid code|failed to exchange authorization code/i;

/** A `claude.ai`/console OAuth authorize URL, captured from the screen if present. */
const authUrlCapture =
  /(https?:\/\/[^\s'"]*(?:claude\.com|claude\.ai|anthropic\.com)\/oauth[^\s'"]*)/i;

/** Extract the first authorization URL on screen, or undefined when none is shown yet. */
export function extractAuthUrl(text: string): string | undefined {
  return authUrlCapture.exec(text)?.[1];
}

/**
 * The ACTIVE region of the screen: the last few non-blank lines, where the CLI's
 * current prompt/banner lives. Sensitive stage matching (code prompt, success,
 * failure) is scoped to this tail so unrelated model/repository output scrolled
 * into the viewport cannot spoof a login stage or trigger code disclosure.
 */
export function activeRegion(text: string): string {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  return lines.slice(-6).join("\n");
}

/**
 * Classify the native modal's shared grammar. Pending includes an incomplete
 * identity/footer; only complete grants blocked status and acknowledgement authority.
 */
export function classifyClaudeLoginSuccess(text: string): "absent" | "pending" | "complete" {
  const region = activeRegion(text)
    .split("\n")
    .map((row) => row.trim())
    .join("\n");
  const modal = /(?:^|\n)❯ \/login\n[─━]{3,}\nLogin\nLogged in as([^\n]*)(?:\n([^\n]*))?$/.exec(
    region,
  );
  if (!modal) return "absent";
  return /^ \S.*$/.test(modal[1]!) &&
    /^login successful\. press enter to continue(?:…|\.\.\.)?$/.test(
      normalizedScreenText(modal[2] ?? ""),
    )
    ? "complete"
    : "pending";
}

/** Complete native modal required by both input blocking and guarded acknowledgement. */
export function isClaudeLoginSuccessDialog(text: string): boolean {
  return classifyClaudeLoginSuccess(text) === "complete";
}

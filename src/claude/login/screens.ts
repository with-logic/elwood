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

/** The acknowledgement occupies at most one row per word. */
const maxAcknowledgementRows = 6;
const loginModal = new RegExp(
  String.raw`(?:^|\n)❯ /login\n+[─━]{3,}\n+Login\n+Logged in as([^\n]*)(?:\n+([^\n]+(?:\n[^\n]+){0,${maxAcknowledgementRows - 1}}))?$`,
);

/** Keep the four anchor rows and the full acknowledgement. */
function loginModalTail(text: string): string {
  const rows: string[] = [];
  let end = text.trimEnd().length;
  let nonblank = 0;
  while (end > 0 && nonblank < 4 + maxAcknowledgementRows) {
    const start = text.lastIndexOf("\n", end - 1) + 1;
    const row = text.slice(start, end).trim();
    rows.push(row);
    if (row !== "") nonblank++;
    end = start - 1;
  }
  return rows.reverse().join("\n");
}

/**
 * Classify the native modal's shared grammar. Pending includes an incomplete
 * identity/footer; only complete grants blocked status and acknowledgement authority.
 */
export function classifyClaudeLoginSuccess(text: string): "absent" | "pending" | "complete" {
  if (!text.includes("❯ /login")) return "absent";
  // Keep blank rows inside the acknowledgement: a gap breaks a wrapped label.
  const region = loginModalTail(text);
  const modal = loginModal.exec(region);
  if (!modal) return "absent";
  const footer = modal[2] ?? "";
  const label = normalizedScreenText(footer).replace(/(?:…|\.\.\.)$/, "");
  const acknowledgement = "login successful. press enter to continue";
  if (label === acknowledgement && /^ \S.*$/.test(modal[1]!)) return "complete";
  // Extra rows can also be a new prompt after a dismissed success modal.
  if (footer.includes("\n") && !`${acknowledgement}...`.startsWith(label)) return "absent";
  return "pending";
}

/** Complete native modal required by both input blocking and guarded acknowledgement. */
export function isClaudeLoginSuccessDialog(text: string): boolean {
  return classifyClaudeLoginSuccess(text) === "complete";
}

/** A fresh full modal or ordinary success banner lets the driver wait for readiness. */
export function freshLoginSuccess(baseline: string): (text: string) => boolean {
  const wasPresent =
    loginSucceeded.test(activeRegion(baseline)) ||
    classifyClaudeLoginSuccess(baseline) !== "absent";
  return (text) => {
    if (wasPresent) return false;
    const modal = classifyClaudeLoginSuccess(text);
    return modal === "complete" || (modal === "absent" && loginSucceeded.test(activeRegion(text)));
  };
}

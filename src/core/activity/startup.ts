/** Redact and bound the live-only startup screen activity (PRD §5.4, C-ATTN-06, C-ATTN-11). */
import type { InitialReadyBackstopWarning } from "../warnings/lifecycle.ts";
import { type CredentialTest, maskCredentialValues } from "./credential-mask.ts";
import type { ElwoodAgentKind } from "./index.ts";

const maxStartupScreenCodeUnits = 8_192;
/**
 * What a report carries in place of the screen once a start has shown one of the agent's
 * sign-in screens, which can show a credential in any format (C-ATTN-06).
 */
export const redactedSignInScreenText = "[REDACTED: start showed a sign-in screen]";
/** What a report carries in place of a screen too dense to check for the launch's credentials. */
export const uncheckedScreenText = "[REDACTED: screen too dense to check for credentials]";
/**
 * What a report carries in place of the screen while the launch has not reported every
 * credential value it counted: before its handoff, or when a value's record is missing.
 */
export const unreportedCredentialsText = "[REDACTED: launch did not report all its credentials]";
/** A launch has not reported every credential value it counted (PRD §4.2, §5.4). */
export const unreportedCredentials = "unreported";
/**
 * What a report checks a screen against: the test of the launch's credential values,
 * `unreportedCredentials`, or `undefined` when the launch counted none or has no handoff.
 */
export type LaunchCredentialCheck = CredentialTest | typeof unreportedCredentials | undefined;
/**
 * A whole `sk-` key-shaped token has at least this many characters after `sk-`, so a short
 * token such as `sk-short` passes, while a key the agent masked with dots
 * (`sk-ant-...Tail`) is still caught.
 */
const minKeyChars = 8;
/**
 * An `sk-` API-key-shaped token a CLI showed, such as a key it prefilled from its
 * environment. This is a shape heuristic, not credential validation: other credentials
 * and tokens of other shapes pass through unchanged. `\b` keeps `task-…` intact.
 */
const skKeyShape = new RegExp(`\\bsk-[A-Za-z0-9._-]{${minKeyChars},}`, "g");
/**
 * A character a wrapped key carries across rows. It is narrower than a whole token's:
 * a dot ends a masked key, so masked text never continues onto the next row.
 */
const wrappedKeyChar = "[A-Za-z0-9_-]";
/** Spaces and an optional `│` box border, within one row. */
const border = "[^\\S\\n]*(?:│[^\\S\\n]*)?";
const rowBreak = `${border}\\n${border}`;
/**
 * A key wrapped across rows, captured. A row ends in `sk-` and any key characters, or in
 * only the `s` or `sk` of the prefix, and the next row's leading run of key characters
 * completes `sk-` and a key character. Each following row's leading run continues the key
 * while the run before it was all its row held, apart from spaces and a border.
 *
 * An `sk-` run that does not wrap is matched uncaptured, so the scan resumes after it.
 * Every later `sk-` in that run would fail for the same reason, and retrying each would
 * make a wide row of them quadratic.
 */
const wrapStart =
  `sk-${wrappedKeyChar}*${rowBreak}${wrappedKeyChar}|` +
  `sk${rowBreak}-${wrappedKeyChar}|s${rowBreak}k-${wrappedKeyChar}`;
const wrapRest = `${wrappedKeyChar}*(?:${rowBreak}${wrappedKeyChar}+)*`;
const wrappedKey = new RegExp(`\\b(?:((?:${wrapStart})${wrapRest})|sk-${wrappedKeyChar}*)`, "g");
const wrappedKeyStart = new RegExp(`^(?:sk-${wrappedKeyChar}*|sk?)`);
const wrappedKeyRun = new RegExp(`(\\n${border})${wrappedKeyChar}+`, "g");

/**
 * Redact each `sk-` key-shaped token. The first part of a wrapped key becomes
 * `sk-[REDACTED]` and each continuing run `[REDACTED]`, even when that run is a word.
 */
function redactSkKeys(screen: string): string {
  return screen
    .replace(wrappedKey, (run: string, key?: string) =>
      key === undefined
        ? run
        : key.replace(wrappedKeyStart, "sk-[REDACTED]").replace(wrappedKeyRun, "$1[REDACTED]"),
    )
    .replace(skKeyShape, "sk-[REDACTED]");
}

/** Reported from the readiness deadline (C-ATTN-11) or at the backstop (C-ATTN-06). */
export type UnrecognizedStartupLabel =
  | "initial_ready_deadline"
  | InitialReadyBackstopWarning["code"];

export type UnrecognizedStartupActivity = {
  readonly elwoodSessionId: string;
  readonly agent: ElwoodAgentKind;
  readonly source: "terminal";
  readonly kind: "unrecognized_startup";
  readonly label: UnrecognizedStartupLabel;
  /**
   * The screen, trailing whitespace removed and limited to its last 8,192 UTF-16 units.
   * Each credential value the launch reported (C-PTY-10) that the screen shows whole is
   * `[REDACTED]`, then each `sk-` API-key-shaped token is `sk-[REDACTED]`, including a key
   * wrapped across rows, whose continuing runs are redacted even when they are words. A value
   * shown in part, cut short or elided, a credential the launch did not report, and account
   * details can remain. A screen too dense to check is `[REDACTED: screen too dense to check for
   * credentials]`, and any screen is `[REDACTED: launch did not report all its credentials]`
   * until the launch has reported every value it counted. Once the start has shown one of the
   * agent's sign-in screens, the text is `[REDACTED: start showed a sign-in screen]` instead
   * (C-ATTN-06).
   */
  readonly text: string;
};

/** What one startup report is made from. */
export type UnrecognizedStartupInput = {
  readonly agent: ElwoodAgentKind;
  readonly elwoodSessionId: string;
  readonly screen: string;
  /** Which report: the backstop's, by default. */
  readonly label?: UnrecognizedStartupLabel | undefined;
  /** What the launch reported of its CLI's credential values (C-PTY-10). */
  readonly credentialTest?: LaunchCredentialCheck;
};

/** The screen with the launch's credential values masked, or the text that stands in for it. */
function maskedScreen(screen: string, credentialTest: LaunchCredentialCheck | undefined): string {
  if (credentialTest === undefined) return screen;
  if (credentialTest === unreportedCredentials) return unreportedCredentialsText;
  return maskCredentialValues(screen, credentialTest) ?? uncheckedScreenText;
}

/**
 * Mask the launch's credential values, when it reported any, and redact `sk-` API-key-shaped
 * tokens, then trim trailing whitespace and retain up to 8,192 UTF-16 units without
 * splitting a surrogate pair (C-ATTN-06). Redacting first keeps the cut from leaving a
 * value's tail, or a key's without its `sk-`.
 */
export function redactStartupScreen(screen: string, credentialTest: LaunchCredentialCheck): string {
  return (
    redactSkKeys(maskedScreen(screen, credentialTest))
      .trimEnd()
      .slice(-maxStartupScreenCodeUnits)
      // Drop the low surrogate if the cut fell inside a character.
      .replace(/^[\udc00-\udfff]/u, "")
  );
}

export function unrecognizedStartupActivity({
  agent,
  elwoodSessionId,
  screen,
  label = "initial_ready_backstop",
  credentialTest,
}: UnrecognizedStartupInput): UnrecognizedStartupActivity {
  const text = redactStartupScreen(screen, credentialTest);
  return {
    elwoodSessionId,
    agent,
    source: "terminal",
    kind: "unrecognized_startup",
    label,
    text,
  };
}

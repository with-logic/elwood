/** A bounded, credential-masked line from the final native startup error (§5.5, C-ATTN-06). */
import { redactStartupScreen } from "../../core/activity/startup.ts";
import { cachedLiveSnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { launchCredentialTest } from "../../terminal/launch/handoff.ts";

// Keep one native reason short enough to include in a typed error or a CLI error document.
const maxStartupExitLineCodeUnits = 400;
const nativeErrorLine = /^\s*(?:error|fatal|caused by)\s*:\s*\S|\bsandbox helper(?:\s+failed\b|:)/i;

export function codexStartupErrorLine(
  terminal: ElwoodTerminal,
  signInScreen: (text: string) => boolean,
): string | undefined {
  if (terminal.renderFailed) return undefined;
  const { text } = cachedLiveSnapshot(terminal);
  if (signInScreen(text)) return undefined;
  const safe = redactStartupScreen(text, launchCredentialTest(terminal.xterm));
  return safe
    .split("\n")
    .findLast((line) => nativeErrorLine.test(line))
    ?.trim()
    .slice(0, maxStartupExitLineCodeUnits)
    .replace(/[\ud800-\udbff]$/u, "");
}

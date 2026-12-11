/** A bounded, credential-masked line from the final native startup error (§5.7, C-ATTN-06). */
import { unrecognizedStartupActivity } from "../../core/activity/startup.ts";
import { cachedLiveSnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { launchCredentialTest } from "../../terminal/launch/handoff.ts";

export function startupExitLine(
  terminal: ElwoodTerminal | undefined,
  signInScreen: (text: string) => boolean,
): string | undefined {
  if (terminal === undefined || terminal.renderFailed) return undefined;
  const { text } = cachedLiveSnapshot(terminal);
  if (signInScreen(text)) return undefined;
  const safe = unrecognizedStartupActivity({
    agent: "codex",
    elwoodSessionId: "",
    screen: text,
    credentialTest: launchCredentialTest(terminal.xterm),
  }).text;
  const lines = safe.trimEnd().split("\n");
  const error = lines.findLastIndex((line) => /^\s*(?:error|fatal|caused by):/i.test(line));
  if (error < 0) return undefined;
  return lines.at(-1)!.trim().slice(0, 400);
}

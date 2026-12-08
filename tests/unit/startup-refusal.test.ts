/**
 * Each adapter's startup refusal list against real captured screens: every phrase holds its
 * screen, at any width, and a transcript that quotes one does not (PRD §5.4, C-ATTN-14).
 */
import { expect, test } from "vitest";
import { claudeRefusedStartupScreen } from "../../src/claude/session/startup-refusal.ts";
import { codexRefusedStartupScreen } from "../../src/codex/session/startup-refusal.ts";
import { captures142 } from "../fixtures/codex-cursor-142.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";

const codexTrust142 =
  captures142.find(({ text }) => text.includes("Do you trust the contents"))?.text ?? "";

test.each([
  ["0.171.0 sign-in", capturedFrame("codex-0.171.0/startup/sign-in")],
  ["0.174.0 update offer", capturedFrame("codex-0.174.0/update/offer-100x30")],
  ["0.155.1 update offer", capturedFrame("codex-0.155.1/update-100x30")],
  ["0.164.0 Folder access", capturedFrame("codex-0.164.0/trust/folder-access")],
  ["0.156.1 Folder access", capturedFrame("codex-0.156.1/folder-access")],
  ["0.174.0 sign-in submenu", capturedFrame("codex-0.174.0/startup/sign-in-other-100")],
  [
    "0.174.0 sign-in submenu at 40 columns",
    capturedFrame("codex-0.174.0/startup/sign-in-other-40"),
  ],
  ["0.174.0 API key page", capturedFrame("codex-0.174.0/startup/api-key-page-100")],
  ["0.174.0 API key page at 40 columns", capturedFrame("codex-0.174.0/startup/api-key-page-40")],
  [
    "0.174.0 API key page with a detected key",
    capturedFrame("codex-0.174.0/startup/api-key-page-detected-70"),
  ],
  ["0.142 trust question", codexTrust142],
  ["0.142 trust question wrapped at 30 columns", wrap(codexTrust142, 30)],
])("C-ATTN-14 Codex refuses its %s", (_, frame) => {
  expect(codexRefusedStartupScreen(frame)).toBe(true);
});

const codexTurn = capturedFrame("codex-0.174.0/composer/after-turn-70");

test.each([
  ["0.174.0 idle composer", capturedFrame("codex-0.174.0/composer/idle-70")],
  ["0.174.0 boot composer", capturedFrame("codex-0.174.0/update/start-boot-composer")],
  ["0.172.0 passive update notice", capturedFrame("codex-0.172.0/update/start-notice-partial")],
  [
    "0.174.0 transcript quoting the phrases",
    codexTurn
      .replace("› Reply with just: ok", "› Should I pick Trust and continue?")
      .replace(
        "• ok",
        "• Welcome to Codex, OpenAI's agent. Choose Update now, then Sign in with ChatGPT.",
      ),
  ],
])("C-ATTN-14 Codex does not refuse its %s", (_, frame) => {
  expect(codexRefusedStartupScreen(frame)).toBe(false);
});

test.each([
  ["2.1.332 text-style picker", capturedFrame("claude-2.1.332/startup/theme-picker")],
  [
    "2.1.339 text-style picker at 40 columns",
    capturedFrame("claude-2.1.339/startup/text-style-40"),
  ],
  ["2.1.332 single MCP server prompt", capturedFrame("claude-2.1.332/trust/mcp-server-100")],
  ["2.1.339 MCP server checklist", capturedFrame("claude-2.1.339/startup/mcp-servers-100")],
  [
    "2.1.339 MCP server checklist at 40 columns",
    capturedFrame("claude-2.1.339/startup/mcp-servers-40"),
  ],
  ["2.1.339 API key question", capturedFrame("claude-2.1.339/startup/api-key-100")],
  ["2.1.339 API key question at 40 columns", capturedFrame("claude-2.1.339/startup/api-key-40")],
  ["2.1.339 login method choice", capturedFrame("claude-2.1.339/startup/login-method-100")],
  ["2.1.310 trust question", capturedFrame("claude-2.1.310/folder-trust-yes")],
  ["2.1.329 trust question", capturedFrame("claude-2.1.329/trust/workspace-mcp-120")],
  [
    "terminal-setup offer inside a box, wrapped",
    "│ Use Claude Code's terminal │\n│ setup?                     │\n│ ❯ 1. Yes                   │",
  ],
])("C-ATTN-14 Claude refuses its %s", (_, frame) => {
  expect(claudeRefusedStartupScreen(frame)).toBe(true);
});

test.each([
  ["2.1.339 Security notes screen", capturedFrame("claude-2.1.339/startup/security-notes-100")],
  [
    "reply quoting the trust answer",
    "⏺ Pick Yes, I trust this folder when Claude asks.\n  Then Choose the text style.\n\n> ",
  ],
  ["prompt history quoting it", "> Should I answer Yes, I trust this folder?\n\n⏺ Yes.\n\n> "],
])("C-ATTN-14 Claude does not refuse a %s", (_, frame) => {
  expect(claudeRefusedStartupScreen(frame)).toBe(false);
});

/** The frame's rows word-wrapped at `cols`, as a TUI redraws them in a narrow pane. */
function wrap(frame: string, cols: number): string {
  return frame
    .split("\n")
    .flatMap((row) => row.match(new RegExp(`(?:^|\\S).{0,${cols - 1}}(?=\\s|$)`, "g")) ?? [""])
    .join("\n");
}

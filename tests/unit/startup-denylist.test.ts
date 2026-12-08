/**
 * Each adapter's startup denylist against real captured screens: every phrase matches its
 * screen, at any width, and screens off the list do not (PRD §5.4, C-ATTN-14). The readiness
 * gate, not this matcher, tells a listed screen from a transcript quoting one.
 */
import { expect, test } from "vitest";
import { matchesClaudeStartupDenylist } from "../../src/claude/session/startup-denylist.ts";
import { matchesCodexStartupDenylist } from "../../src/codex/session/startup-denylist.ts";
import { stagedEcho, withoutStagedEcho } from "../../src/runtime/readiness/startup-denylist.ts";
import { captures142 } from "../fixtures/codex-cursor-142.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";

/** The sign-in screen's own option, with no welcome header above it. */
const signInOptions = capturedFrame("codex-0.171.0/startup/sign-in")
  .split("\n")
  .filter((row) => !row.includes("Welcome to Codex"))
  .join("\n");
const codexTrust142 = trust142();

function trust142(): string {
  const capture = captures142.find(({ text }) => text.includes("Do you trust the contents"));
  if (!capture) throw new Error("the 0.142 trust capture in codex-cursor-142.ts is missing");
  return capture.text;
}

test.each([
  ["0.171.0 sign-in", capturedFrame("codex-0.171.0/startup/sign-in")],
  ["0.171.0 sign-in options without the welcome header", signInOptions],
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
  ["0.142 trust question wrapped at 30 columns in a box", box(wrap(codexTrust142, 30), "│")],
])("C-ATTN-14 Codex denies its %s", (_, frame) => {
  expect(matchesCodexStartupDenylist(frame)).toBe(true);
});

test.each([
  ["0.174.0 idle composer", capturedFrame("codex-0.174.0/composer/idle-70")],
  ["0.174.0 boot composer", capturedFrame("codex-0.174.0/update/start-boot-composer")],
  ["0.172.0 passive update notice", capturedFrame("codex-0.172.0/update/start-notice-partial")],
])("C-ATTN-14 Codex does not deny its %s", (_, frame) => {
  expect(matchesCodexStartupDenylist(frame)).toBe(false);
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
  ["2.1.339 terminal-setup offer", capturedFrame("claude-2.1.339/startup/terminal-setup-100")],
  [
    "2.1.339 terminal-setup offer at 40 columns",
    capturedFrame("claude-2.1.339/startup/terminal-setup-40"),
  ],
  [
    "2.1.339 MCP server checklist wrapped at 30 columns in a heavy box",
    box(wrap(capturedFrame("claude-2.1.339/startup/mcp-servers-40"), 30), "┃"),
  ],
])("C-ATTN-14 Claude denies its %s", (_, frame) => {
  expect(matchesClaudeStartupDenylist(frame)).toBe(true);
});

test("C-ATTN-14 Claude does not deny its 2.1.339 Security notes screen", () => {
  expect(
    matchesClaudeStartupDenylist(capturedFrame("claude-2.1.339/startup/security-notes-100")),
  ).toBe(false);
});

/** The frame's rows inside a box whose side is `border`, as a TUI draws a bordered panel. */
function box(frame: string, border: string): string {
  const rows = frame.split("\n");
  const width = Math.max(...rows.map((row) => row.length));
  return rows.map((row) => `${border} ${row.padEnd(width)} ${border}`).join("\n");
}

/** The frame's rows word-wrapped at `cols`, as a TUI redraws them in a narrow pane. */
function wrap(frame: string, cols: number): string {
  return frame
    .split("\n")
    .flatMap((row) => row.match(new RegExp(`(?:^|\\S).{0,${cols - 1}}(?=\\s|$)`, "g")) ?? [""])
    .join("\n");
}

test.each([
  ["its echo before the cursor", "a screen\n› Update now the", "", "Update now the", false],
  [
    "its echo wrapped onto the cursor row",
    "› Update now\n  the README",
    "",
    "Update now the README",
    false,
  ],
  ["a listed screen above its echo", "[ Update now ]\n› Update now", "", "Update now", true],
  ["an echo out of view", "[ Update now ]\n› Update now the", "", "Update now the README", true],
  ["text that only ends with it", "› yesUpdate now", "", "Update now", true],
  ["an image's empty staged text", "[ Update now ]\n› ", "", "", true],
  ["a cursor before the phrase", "› ", "1. Sign in with ChatGPT", "Sign in with ChatGPT", true],
] as const)("C-API-76 the denylist read without Elwood's staged echo: %s", (_, before, after, staged, listed) => {
  const frame = withoutStagedEcho(before, after, stagedEcho(staged)) ?? `${before}${after}`;
  expect(matchesCodexStartupDenylist(frame)).toBe(listed);
});

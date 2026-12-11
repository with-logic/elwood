/**
 * Compile-time regression guards for the trust/startup discriminated unions.
 * Locks in PRD §5.1 and §5.4 (C-CLAUDE-10/11/14, C-CODEX-11/12/15): these types
 * make invalid states unrepresentable, and each `@ts-expect-error` below turns
 * into an UNUSED-directive typecheck failure if the exported types are ever
 * widened back to admit the invalid state it rejects.
 */

import { describe, expect, expectTypeOf, test } from "vitest";
import type { StartupPromptOutcome } from "../../src/core/startup/automation.ts";
import type { TrustPromptIdFor, TrustPromptSpec } from "../../src/core/trust/prompts.ts";
import type { AutotrustUnverifiedWarning } from "../../src/core/warnings/autotrust.ts";

import type { ScreenUnrecognizedWarning } from "../../src/core/warnings/screen.ts";

test("C-ATTN-15 an unknown dialog check has only its own warning message", () => {
  type Dialog = Extract<ScreenUnrecognizedWarning, { check: "dialog" }>;
  expectTypeOf<
    Dialog["message"]
  >().toEqualTypeOf<"Elwood could not identify the native option dialog.">();
});

test("C-ATTN-15 a trust wording warning carries a label for its own agent", () => {
  type Wording = Extract<AutotrustUnverifiedWarning, { check: string }>;
  expectTypeOf<Extract<Wording, { agent: "claude" }>["label"]>().toEqualTypeOf<
    TrustPromptIdFor<"claude">
  >();
  expectTypeOf<Extract<Wording, { agent: "codex" }>["label"]>().toEqualTypeOf<
    TrustPromptIdFor<"codex">
  >();
});

const headerPattern = /trust/i;
const descriptionPattern = /^$/;
const optionPattern = /^(Yes|No)$/;
const accept = /yes/i;

describe("trust-prompt type guards", () => {
  test("C-CLAUDE-10 C-CODEX-15 TrustPromptSpec rejects unknown ids and mismatched answerPolicy", () => {
    const validClaude = {
      agent: "claude",
      id: "plugin_trust",
      headerPattern,
      descriptionPattern,
      optionPattern,
      accept,
      answerPolicy: "autotrust",
    } satisfies TrustPromptSpec;
    const validHook = {
      agent: "codex",
      id: "hook_trust",
      headerPattern,
      descriptionPattern,
      optionPattern,
      accept,
      answerPolicy: "always",
    } satisfies TrustPromptSpec;

    const typoId = {
      agent: "claude",
      // @ts-expect-error a misspelled/unknown Claude id is not a valid trust label.
      id: "plugin_truts",
      headerPattern,
      descriptionPattern,
      optionPattern,
      accept,
      answerPolicy: "autotrust",
    } satisfies TrustPromptSpec;
    const alwaysOnClaude = {
      agent: "claude",
      id: "plugin_trust",
      headerPattern,
      descriptionPattern,
      optionPattern,
      accept,
      answerPolicy: "always",
      // @ts-expect-error only Codex hook_trust may be answerPolicy "always"; third-party prompts stay gated.
    } satisfies TrustPromptSpec;
    const alwaysOnCodexWorkspace = {
      agent: "codex",
      id: "workspace_trust",
      headerPattern,
      descriptionPattern,
      optionPattern,
      accept,
      answerPolicy: "always",
      // @ts-expect-error only hook_trust may be answerPolicy "always"; Codex folder trust stays gated.
    } satisfies TrustPromptSpec;

    expect(validClaude.id).toBe("plugin_trust");
    expect(validHook.answerPolicy).toBe("always");
    expect(typoId.agent).toBe("claude");
    expect(alwaysOnClaude.id).toBe("plugin_trust");
    expect(alwaysOnCodexWorkspace.id).toBe("workspace_trust");
  });

  test("C-CLAUDE-11 C-CODEX-12 StartupPromptOutcome correlates labels to their agent", () => {
    const claudeAnswered = {
      kind: "answered",
      prompt: "browser_tools",
      input: "2",
    } satisfies StartupPromptOutcome<"claude">;
    const codexAnswered = {
      kind: "answered",
      prompt: "update",
      input: "1",
    } satisfies StartupPromptOutcome<"codex">;

    const claudeWithCodexLabel = {
      kind: "answered",
      // @ts-expect-error `update` is Codex-only and cannot label a Claude automation.
      prompt: "update",
      input: "1",
    } satisfies StartupPromptOutcome<"claude">;
    const codexWithClaudeBrowser = {
      kind: "answered",
      // @ts-expect-error `browser_tools` is Claude-only and cannot label a Codex automation.
      prompt: "browser_tools",
      input: "1",
    } satisfies StartupPromptOutcome<"codex">;
    const codexWithClaudeMcp = {
      kind: "answered",
      // @ts-expect-error `mcp_trust` is a Claude-only trust id and cannot label a Codex automation.
      prompt: "mcp_trust",
      input: "1",
    } satisfies StartupPromptOutcome<"codex">;

    expect(claudeAnswered.prompt).toBe("browser_tools");
    expect(codexAnswered.prompt).toBe("update");
    expect(claudeWithCodexLabel.kind).toBe("answered");
    expect(codexWithClaudeBrowser.kind).toBe("answered");
    expect(codexWithClaudeMcp.kind).toBe("answered");
  });

  test("C-CLAUDE-14 an option_pending automation is limited to that agent's trust ids", () => {
    const validPending = {
      kind: "option_pending",
      prompt: "mcp_trust",
    } satisfies StartupPromptOutcome<"claude">;

    const claudeNonTrustPending = {
      kind: "option_pending",
      prompt: "browser_tools",
      // @ts-expect-error `browser_tools` is a non-trust prompt and can never be recognized-but-option-pending.
    } satisfies StartupPromptOutcome<"claude">;
    const codexNonTrustPending = {
      kind: "option_pending",
      prompt: "update",
      // @ts-expect-error `update` is a non-trust prompt and can never be recognized-but-option-pending.
    } satisfies StartupPromptOutcome<"codex">;

    expect(validPending.prompt).toBe("mcp_trust");
    expect(claudeNonTrustPending.kind).toBe("option_pending");
    expect(codexNonTrustPending.kind).toBe("option_pending");
  });
});

/** Native trust and MCP warning layouts, with real writes and no model turn (C-E2E-09/C-CODEX-15). */
import assert from "node:assert/strict";
import test from "node:test";
import { codexTrustClearance } from "../../src/codex/screen-table.ts";
import { codexWarningsFromText } from "../../src/codex/startup-prompts.ts";
import { TrustPromptResponder } from "../../src/core/trust/responder.ts";
import {
  nativeCodex,
  nativeCodexCols,
  unauthenticatedMcp,
} from "./codex-native-startup-harness.ts";
import { codexAuthMissing, skipIf, skipReason, waitFor } from "./helpers.ts";
import { codexFolderTrust } from "./trust-screens.ts";

// Codex before 0.154 painted MCP diagnostics in its startup region. 0.154 collapses them to
// `⚠ 1 MCP startup issue · ctrl + t for details`, and 0.164 to a composer-footer badge.
const detailedWarnings = /MCP startup incomplete|MCP server is not logged in/;
const collapsedWarnings = /MCP startup issue/;
const warningBadge = /⚠ [1-9]\d* warnings? · f2 to view/;

test("C-E2E-09 real Codex trust gates clear and native MCP warnings keep their documented surface", {
  skip: skipIf(skipReason("codex"), codexAuthMissing()),
  timeout: 150_000,
}, async (t) => {
  const mcp = await unauthenticatedMcp();
  let native: ReturnType<typeof nativeCodex> | undefined;
  // Clearance with the drawn width, as the live session reads it: without it, Codex 0.174's rule
  // under the composer is not evidence (C-CODEX-29), and no gate would ever clear.
  const responder = new TrustPromptResponder(
    "codex",
    (text) => codexTrustClearance(text, { cols: nativeCodexCols }),
    true,
  );
  try {
    native = nativeCodex(mcp.url);
    const active = native;
    // Independent raw-frame predicates prevent a false-negative production parser
    // from making this test believe that a still-visible native gate has cleared.
    const directory = await waitFor(
      () => {
        const frame = active.frame();
        return codexFolderTrust.question.test(frame) && codexFolderTrust.affirmative.test(frame)
          ? frame
          : undefined;
      },
      "native directory trust options",
      // Under load, 0.164 painted its gate up to 30.6 s after first output (docs/cli-behavior.md).
      45_000,
    );
    await answer(directory, "workspace_trust", "1\r");
    const hooks = await waitFor(
      () => {
        const frame = active.frame();
        return /Hooks need review/.test(frame) && /Trust all and continue/.test(frame)
          ? frame
          : undefined;
      },
      "native hook trust options",
      25_000,
    );
    assert.doesNotMatch(hooks, codexFolderTrust.question);
    await answer(hooks, "hook_trust", "2\r");
    const startup = await waitFor(
      () => {
        const frame = active.frame();
        return /OpenAI Codex \(v/.test(frame) &&
          !/Hooks need review/.test(frame) &&
          !codexFolderTrust.question.test(frame) &&
          [detailedWarnings, collapsedWarnings, warningBadge].some((shown) => shown.test(frame))
          ? frame
          : undefined;
      },
      "cleared native trust gates and startup warning",
      25_000,
    );
    const version = /OpenAI Codex \(v([^)]*)\)/.exec(startup)?.[1];
    assert.ok(version, "native welcome identifies the CLI version");
    t.diagnostic(`Native Codex ${version}, 100 × 40 PTY, isolated config, no model turn`);
    if (warningBadge.test(startup)) {
      // Codex 0.164 shows only a count. Its detail is in the transcript overlay, which Elwood
      // never opens and where conversation also renders, so a session sees the count alone:
      // the frame reads as the composer, and no frame Codex rendered on the way there yields
      // an MCP warning (PRD §5.7).
      assert.ok(
        codexTrustClearance(startup, { cols: nativeCodexCols }),
        `the badge frame reads as the composer:\n${startup}`,
      );
      const rendered = active.frames();
      t.diagnostic(`${rendered.length} rendered startup frames`);
      for (const frame of rendered)
        assert.deepEqual(codexWarningsFromText(frame, "native-startup"), [], frame);
      return;
    }
    // Codex 0.154 collapses diagnostics; Ctrl+T reveals the native transcript overlay.
    if (collapsedWarnings.test(startup)) await active.terminal.sendInput("\u0014");
    const warningFrame = await waitFor(
      () => {
        const frame = active.frame();
        return /The elwood_probe MCP server is not logged in/.test(frame) &&
          /MCP startup incomplete \(failed: elwood_probe\)/.test(frame)
          ? frame
          : undefined;
      },
      "native MCP login and startup diagnostics",
      15_000,
    );
    const warnings = codexWarningsFromText(warningFrame, "native-startup");
    assert.ok(
      warnings.some(
        (warning) =>
          warning.code === "mcp_server_not_logged_in" &&
          warning.mcpServerName === "elwood_probe" &&
          warning.recoveryCommand === "codex mcp login elwood_probe",
      ),
    );
    assert.ok(
      warnings.some(
        (warning) =>
          warning.code === "mcp_startup_incomplete" &&
          warning.failedServers.join(",") === "elwood_probe",
      ),
    );

    async function answer(frame: string, prompt: string, expected: string): Promise<void> {
      const writes: string[] = [];
      const result = responder.handle(
        frame,
        async (input) => {
          writes.push(input);
          await active.terminal.sendInput(input);
        },
        active.frame,
      );
      assert.equal(result?.kind, "attempted", `native ${prompt} must be recognized`);
      if (result?.kind !== "attempted") throw new Error(`Unrecognized ${prompt}:\n${frame}`);
      assert.equal(result.automation.prompt, prompt);
      assert.equal(await result.settled, "answered");
      assert.ok(writes.length > 0, "the native prompt received an affirmative reply");
      assert.ok(
        writes.every((input) => input === expected),
        "every retry uses the native affirmative",
      );
    }
  } finally {
    responder.dispose();
    try {
      await native?.close();
    } finally {
      await mcp.close();
    }
  }
});

/** Replay the 100 × 40 native trust and MCP 401 captures from C-E2E-09 (C-CODEX-15). */
import { afterEach, expect, test } from "vitest";
import { codexTrustClearance } from "../../src/codex/screen-table.ts";
import { codexWarningsFromText } from "../../src/codex/startup-prompts.ts";
import { startCodex } from "../../src/index.ts";
import { codexFolderTrust } from "../e2e/trust-screens.ts";
import { codexComposer, codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { clear, directoryTrustFor, folderAccessFor } from "./launch-trust-frames.ts";

afterEach(resetFakes);

test.each([
  "0.154.0",
  "0.164.0",
])("C-E2E-09 C-CODEX-15 Codex %s clears both trust gates before showing its MCP warning surface", async (version) => {
  installFakes({ version, supportsHookTrustBypass: false });
  const cwd = tempDir();
  const session = await startCodex({ cwd, autotrust: true, initialSize: { cols: 100, rows: 40 } });
  const pty = ptys[0]!;
  const actions: string[] = [];
  const warnings: string[] = [];
  const frames: string[] = [];
  session.on("activity", (event) => {
    if (event.kind === "startup_prompt") actions.push(event.label);
  });
  session.on("warning", (event) => warnings.push(event.code));
  session.on("terminal:data", () => frames.push(session.terminal.snapshot().text));
  const paint = async (frame: string) => {
    pty.emitData(clear + codexTty(frame.trimEnd()));
    await session.terminal.settled();
    return session.terminal.snapshot().text;
  };
  try {
    const badge = version === "0.164.0";
    const directory = await paint(
      badge
        ? folderAccessFor(cwd, "codex-0.164.0/trust/folder-access-no-hook-bypass")
        : directoryTrustFor(cwd),
    );
    expect(directory).toMatch(codexFolderTrust.question);
    expect(directory).toMatch(codexFolderTrust.affirmative);
    await expect.poll(() => pty.writes).toEqual(["1\r"]);

    const hooks = await paint(
      capturedFrame(badge ? "codex-0.164.0/trust/hooks-no-hook-bypass" : "codex-0.154.0/hooks"),
    );
    expect(hooks).toContain("Hooks need review");
    expect(hooks).toContain("Trust all and continue");
    expect(hooks).not.toMatch(codexFolderTrust.question);
    await expect.poll(() => pty.writes).toEqual(["1\r", "2\r"]);

    const startup = await paint(
      badge ? capturedFrame("codex-0.164.0/boot/warning-badge") : codexComposer,
    );
    expect(startup).toContain(`OpenAI Codex (v${version})`);
    expect(startup).not.toMatch(codexFolderTrust.question);
    expect(startup).not.toContain("Hooks need review");
    expect(codexTrustClearance(startup, { cols: 100 })).toBe(true);
    await expect.poll(() => actions).toEqual(["workspace_trust", "hook_trust"]);
    if (badge) {
      expect(startup).toMatch(/⚠ 1 warning · f2 to view/);
      for (const frame of frames)
        expect(codexWarningsFromText(frame, "native-startup")).toEqual([]);
      expect(warnings).not.toContain("mcp_server_not_logged_in");
      expect(warnings).not.toContain("mcp_startup_incomplete");
    } else {
      expect(startup).toContain("1 MCP startup issue · ctrl + t for details");
      await session.sendKeys("\u0014");
      expect(pty.writes).toEqual(["1\r", "2\r", "\u0014"]);
      const overlay = await paint(capturedFrame("codex-0.154.0/warning-login"));
      expect(codexWarningsFromText(overlay, "native-startup")).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "mcp_server_not_logged_in",
            mcpServerName: "elwood_probe",
            recoveryCommand: "codex mcp login elwood_probe",
          }),
          expect.objectContaining({
            code: "mcp_startup_incomplete",
            failedServers: ["elwood_probe"],
          }),
        ]),
      );
    }
  } finally {
    await session.kill();
  }
});

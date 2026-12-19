/** Compact trust stays bound to the selected frame and launch directory (C-TRUST-01). */
import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createCompactWorkspaceTrustVerifier } from "../../src/claude/workspace-trust/compact-proof.ts";
import { captureClaudeLaunchTrustEvidence } from "../../src/claude/workspace-trust/target.ts";
import { trustView } from "../../src/core/trust/view.ts";
import { checkLaunchDirectory } from "../../src/runtime/session/launch-directory.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";
import { tempDir } from "../helpers/tmp.ts";

test("cancelled compact trust exits when its native frame is unavailable", async () => {
  const terminal = createHeadlessTerminal({ cols: 120, rows: 40 }, () => {});
  try {
    const proof = createCompactWorkspaceTrustVerifier(
      {
        scope: {
          physicalLaunchPath: "/work/project",
          targetPath: "/work/project",
          targetScope: "folder",
        },
        sameDirectories: () => true,
        isCurrent: async () => true,
      },
      () => terminal,
    )!;
    const view = trustView("Trust this folder?", "claude", () => false);
    expect(view.kind).toBe("candidate");
    if (view.kind !== "candidate") return;
    const write = vi.fn<(input: string) => void>();
    const guard = proof.guard(view, write)!;
    await guard("\r", AbortSignal.abort());
    expect(write).not.toHaveBeenCalled();
  } finally {
    terminal.dispose();
  }
});

test("compact trust refuses a directory removed before the final write", async () => {
  const root = tempDir("elwood-compact-trust-moved-");
  const cwd = join(root, "launch");
  mkdirSync(cwd);
  const directory = await checkLaunchDirectory("claude", cwd);
  const evidence = await captureClaudeLaunchTrustEvidence(directory);
  expect(evidence?.sameDirectories()).toBe(true);
  renameSync(cwd, join(root, "moved"));
  expect(evidence?.sameDirectories()).toBe(false);
});

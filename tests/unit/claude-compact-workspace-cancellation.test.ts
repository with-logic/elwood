/** A superseded compact trust attempt leaves no write or warning (C-TRUST-01). */
import { expect, test, vi } from "vitest";
import { createCompactWorkspaceTrustVerifier } from "../../src/claude/workspace-trust/compact-proof.ts";
import { trustView } from "../../src/core/trust/view.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";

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

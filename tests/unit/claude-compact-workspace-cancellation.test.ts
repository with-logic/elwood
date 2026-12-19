/** Compact trust stays bound to the selected frame and launch directory (C-TRUST-01). */
import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createCompactWorkspaceTrustVerifier } from "../../src/claude/workspace-trust/compact-proof.ts";
import { captureClaudeLaunchTrustEvidence } from "../../src/claude/workspace-trust/target.ts";
import { TrustPromptResponder } from "../../src/core/trust/responder.ts";
import { trustView } from "../../src/core/trust/view.ts";
import { checkLaunchDirectory } from "../../src/runtime/session/launch-directory.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";
import { tempDir } from "../helpers/tmp.ts";

test.each([
  true,
  false,
])("unavailable compact trust writes no key (cancelled=%s)", async (cancelled) => {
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
    const signal = cancelled ? AbortSignal.abort() : new AbortController().signal;
    const revoke = vi.fn();
    await guard("\r", signal, revoke);
    expect(write).not.toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledTimes(cancelled ? 0 : 1);
  } finally {
    terminal.dispose();
  }
});

test("revoked trust proof completes quietly before the write", async () => {
  const responder = new TrustPromptResponder("claude", () => false, true, {
    guardWrite: () => (_input, _signal, revoke) => revoke(),
  });
  const screen = [
    "Trust this folder?",
    "",
    " /work/project",
    "",
    " Files here can run code without asking. Learn more: https://code.claude.com/docs/en/permissions",
    "",
    " ❯ No, exit",
    "   Yes, I trust this folder",
    "",
    " enter to confirm · esc to cancel",
  ].join("\n");
  try {
    const write = vi.fn();
    const answer = responder.handle(screen, write, () => screen);
    expect(answer?.kind).toBe("attempted");
    if (answer?.kind !== "attempted") throw new Error("Expected guarded trust attempt");
    await expect(answer.settled).resolves.toBe("cancelled");
    expect(write).not.toHaveBeenCalled();
    expect(responder.inputBlocking).toBe(true);
  } finally {
    responder.dispose();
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

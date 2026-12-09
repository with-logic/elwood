/**
 * Codex 0.175.0's Folder access prompt, captured at 100, 70 and 40 columns. Its `⌃c quit`
 * footer belongs to that gate with its Back choice, its explanation wraps into a lowercase
 * `trust these files.` row at 70 columns, and its folder path wraps at 70 and 40. Each matches
 * the folder it names and no other (PRD §5.4, C-TRUST-02).
 */
import { expect, test } from "vitest";
import { createCodexWorkspaceTrustMatcher } from "../../src/codex/workspace-trust/target.ts";
import { parseTrustCandidates } from "../../src/core/trust/dialog.ts";
import { codexFolderAccessQuitFooter } from "../../src/core/trust/options.ts";
import { trustView } from "../../src/core/trust/view.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";

const temp = "/private/var/folders/78/k17cy4mj2yq_9b1frgv7q3d40000gn/T";
/** The folder each capture was taken in, as Codex printed it. */
const captures = [
  [100, `${temp}/elwood-cap-yIKy6g/project`],
  [70, `${temp}/elwood-cap-GZ0Hpf/project`],
  [40, `${temp}/elwood-cap-V0tYml/project`],
] as const;
const frame = (cols: number) => capturedFrame(`codex-0.175.0/trust/folder-access-w${cols}`);

/**
 * Match `text`, drawn `cols` wide, against a launch in `targetPath`. As the live check does, a
 * row fits when the two cells before its right inset are blank.
 */
function folder(targetPath: string, cols: number) {
  const match = createCodexWorkspaceTrustMatcher({
    launchDirectoryPaths: [targetPath],
    targets: [{ target: { targetPath, targetScope: "folder" }, requiresRepositoryNote: false }],
  });
  return (text: string) => {
    const lines = text.split("\n");
    return match({ lines }, ({ rowIndex, rightInsetCols }) => {
      const end = cols - rightInsetCols;
      return (lines[rowIndex] ?? "").slice(end - 2, end).trim() === "";
    });
  };
}

test.each(
  captures,
)("C-TRUST-02 at %i columns the prompt is the allowlisted Folder access gate", (cols) => {
  const view = trustView(frame(cols), "codex", () => false);
  expect(view.kind === "candidate" && view.valid).toBe(true);
  if (view.kind !== "candidate") return;
  expect([view.spec.id, view.dialog.gateFooter, view.option?.label]).toEqual([
    "workspace_trust",
    codexFolderAccessQuitFooter,
    "Trust and continue",
  ]);
});

test.each(
  captures,
)("C-TRUST-02 at %i columns the prompt matches the folder it names only", (cols, path) => {
  expect(folder(path, cols)(frame(cols))).toMatchObject({
    target: { targetPath: path, targetScope: "folder" },
    declineOutcome: "back",
  });
  expect(folder(`${temp}/elwood-cap-other/project`, cols)(frame(cols))).toBeUndefined();
});

test("C-TRUST-02 the quit footer ends only the Folder access menu whose decline is Back", () => {
  const quit = frame(100).replace("2. Back to Agent Command Center", "2. Quit");
  expect(folder(captures[0][1], 100)(quit)).toBeUndefined();
});

test("C-TRUST-02 a lowercase header-like row under prose continues it; other headers still start", () => {
  const wrapped = parseTrustCandidates(frame(70));
  expect(wrapped.map(({ dialog }) => dialog.header.slice(0, 18))).toEqual(["Trust this folder?"]);
  const capitalized = frame(70).replace("  trust these files.", "  Trust these files.");
  expect(parseTrustCandidates(capitalized)).toHaveLength(2);
  const afterBlank = frame(70).replace("  trust these files.", "\n  trust these files.");
  expect(parseTrustCandidates(afterBlank)).toHaveLength(2);
  // With no row above, there is no prose to continue.
  expect(
    parseTrustCandidates("trust this folder?\n› 1. Yes, continue\n  2. No, quit"),
  ).toHaveLength(1);
});

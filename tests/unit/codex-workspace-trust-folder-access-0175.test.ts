/**
 * Codex 0.175.0's Folder access prompt, captured at 100, 70 and 40 columns. Its `⌃c quit`
 * footer belongs to that gate with its Back choice, its explanation wraps into a lowercase
 * `trust these files.` row at 70 columns, and its folder path wraps at 70 and 40. Each matches
 * the folder it names and no other (PRD §5.4, C-TRUST-02).
 */
import assert from "node:assert/strict";
import { expect, test } from "vitest";
import { createCodexWorkspaceTrustMatcher } from "../../src/codex/workspace-trust/target.ts";
import { parseTrustCandidates } from "../../src/core/trust/dialog.ts";
import { codexFolderAccessQuitFooter } from "../../src/core/trust/options.ts";
import { trustView } from "../../src/core/trust/view.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { folderAccess175, folderAccessRows } from "../helpers/codex-folder-access.ts";

const temp = "/private/var/folders/78/k17cy4mj2yq_9b1frgv7q3d40000gn/T";
/** The folder each capture was taken in, as Codex printed it. */
const captures = [
  [100, `${temp}/elwood-cap-yIKy6g/project`],
  [70, `${temp}/elwood-cap-GZ0Hpf/project`],
  [40, `${temp}/elwood-cap-V0tYml/project`],
] as const;
const frame = (cols: number) => capturedFrame(`codex-0.175.0/trust/folder-access-w${cols}`);

/**
 * Match a frame drawn `cols` wide against a launch in `targetPath`. As the live check does, a
 * row fits when the two cells before its right inset are blank.
 */
function launchMatcher(targetPath: string, cols: number) {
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
  assert(view.kind === "candidate");
  expect([view.valid, view.spec.id, view.dialog.gateFooter, view.option?.label]).toEqual([
    true,
    "workspace_trust",
    codexFolderAccessQuitFooter,
    "Trust and continue",
  ]);
});

test.each(
  captures,
)("C-TRUST-02 at %i columns the prompt matches the folder it names only", (cols, path) => {
  expect(launchMatcher(path, cols)(frame(cols))).toMatchObject({
    target: { targetPath: path, targetScope: "folder" },
    declineOutcome: "back",
  });
  expect(launchMatcher(`${temp}/elwood-cap-other/project`, cols)(frame(cols))).toBeUndefined();
});

/** At 40 columns each path row holds 36 characters. */
const row = (fill: string, length = 36) => `/${fill.repeat(length - 1)}`;

test("C-TRUST-02 a launch path exactly filling its last row reads as continuing, and never matches", () => {
  const exact = `${row("a")}${"b".repeat(36)}`;
  expect(launchMatcher(exact, 40)(folderAccess175(40, exact))).toBeUndefined();
  const short = exact.slice(0, -1);
  expect(launchMatcher(short, 40)(folderAccess175(40, short))).toMatchObject({
    target: { targetPath: short },
  });
});

test("C-TRUST-02 a path with a space at a wrap point never matches, with or without the space", () => {
  const tail = "b".repeat(20);
  // Codex may end a row at the space, leaving the row one cell short of full...
  const short = row("a", 35);
  const endsRow = folderAccessRows(40, [`${short} `, tail]);
  // ...or fill the row and carry the space to the start of the next.
  const full = row("a");
  const startsRow = folderAccessRows(40, [full, ` ${tail}`]);
  for (const [head, drawn] of [
    [short, endsRow],
    [full, startsRow],
  ] as const) {
    expect(launchMatcher(`${head} ${tail}`, 40)(drawn)).toBeUndefined();
    expect(launchMatcher(`${head}${tail}`, 40)(drawn)).toBeUndefined();
    expect(
      launchMatcher(`${head}${tail}`, 40)(folderAccess175(40, `${head}${tail}`)),
    ).toMatchObject({ target: { targetPath: `${head}${tail}` } });
  }
});

test("C-TRUST-02 the quit footer ends only the Folder access menu whose decline is Back", () => {
  const quit = frame(100).replace("2. Back to Agent Command Center", "2. Quit");
  expect(launchMatcher(captures[0][1], 100)(quit)).toBeUndefined();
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
